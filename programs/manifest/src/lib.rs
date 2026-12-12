use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    program::invoke_signed,
    system_instruction,
};
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use anchor_spl::associated_token::get_associated_token_address;
use solana_sha256_hasher::hashv;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

declare_id!("7MTsw8i4ha6DUFJ4BLvgPDtBHihRCjqm6fFhttMeo29G");

const CONFIG_SEED: &[u8] = b"config";
const VAULT_SEED: &[u8] = b"vault";
const VAULT_TOKEN_SEED: &[u8] = b"vault-token";
const CARRIER_SEED: &[u8] = b"carrier";
const AGREEMENT_SEED: &[u8] = b"agreement";
const INVOICE_SEED: &[u8] = b"invoice";
mod ed25519_program { anchor_lang::declare_id!("Ed25519SigVerify111111111111111111111111111"); }
mod instructions_sysvar { anchor_lang::declare_id!("Sysvar1nstructions1111111111111111111111111"); }

#[program]
pub mod manifest {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, harness_pubkey: Pubkey, verifier_program: Pubkey) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.authority = ctx.accounts.authority.key();
        config.harness_pubkey = harness_pubkey;
        config.last_receipt_hash = [0; 32];
        config.usdc_mint = ctx.accounts.mint.key();
        config.require_attestation = false;
        config.verifier_program = verifier_program;
        Ok(())
    }

    pub fn set_harness_key(ctx: Context<Admin>, new_harness_pubkey: Pubkey) -> Result<()> {
        ctx.accounts.config.harness_pubkey = new_harness_pubkey;
        Ok(())
    }

    pub fn set_attestation_required(ctx: Context<Admin>, required: bool) -> Result<()> {
        ctx.accounts.config.require_attestation = required;
        Ok(())
    }

    pub fn upsert_carrier(ctx: Context<UpsertCarrier>, carrier_id: String, payout_wallet: Pubkey) -> Result<()> {
        require!(!carrier_id.is_empty() && carrier_id.len() <= 32, ManifestError::BadId);
        let carrier = &mut ctx.accounts.carrier;
        carrier.carrier_id = carrier_id;
        carrier.payout_wallet = payout_wallet;
        Ok(())
    }

    pub fn upsert_agreement(
        ctx: Context<UpsertAgreement>,
        shipment_id: String,
        carrier_id: String,
        agreed_price_base_units: u64,
        surcharge_cap_total: u64,
    ) -> Result<()> {
        require!(!shipment_id.is_empty() && shipment_id.len() <= 32, ManifestError::BadId);
        require!(!carrier_id.is_empty() && carrier_id.len() <= 32, ManifestError::BadId);
        let agreement = &mut ctx.accounts.agreement;
        agreement.shipment_id = shipment_id;
        agreement.carrier_id = carrier_id;
        agreement.agreed_price_base_units = agreed_price_base_units;
        agreement.surcharge_cap_total = surcharge_cap_total;
        Ok(())
    }

    pub fn record_receipt(
        ctx: Context<RecordReceipt>,
        receipt_hash: [u8; 32],
        prev_hash: [u8; 32],
        decision: u8,
        payment: Option<Payment>,
    ) -> Result<()> {
        require!(decision <= 2, ManifestError::BadDecision);
        let config = &mut ctx.accounts.config;
        let mut payment_bytes = Vec::new();
        payment.serialize(&mut payment_bytes).map_err(|_| ManifestError::BadSignatureInstruction)?;
        // v2: the harness signature covers every argument the program acts on, not only receipt_hash.
        let signed_message: [u8; 32] = hashv(&[
            b"manifest:prog:v2".as_slice(),
            prev_hash.as_slice(),
            receipt_hash.as_slice(),
            [decision].as_slice(),
            payment_bytes.as_slice(),
        ]).to_bytes();
        verify_preceding_ed25519(
            &ctx.accounts.instructions.to_account_info(),
            &config.harness_pubkey,
            &signed_message,
        )?;
        require!(prev_hash == config.last_receipt_hash, ManifestError::BrokenChain);

        if config.require_attestation {
            let (expected, _) = Pubkey::find_program_address(
                &[b"attested_signer_v2", config.harness_pubkey.as_ref()],
                &config.verifier_program,
            );
            require_keys_eq!(ctx.accounts.attestation.key(), expected, ManifestError::BadAttestation);
            require_keys_eq!(*ctx.accounts.attestation.owner, config.verifier_program, ManifestError::BadAttestation);
            require!(ctx.accounts.attestation.lamports() > 0, ManifestError::BadAttestation);
        }

        if decision == 0 {
            if let Some(p) = payment {
                require!(!p.invoice_id.is_empty() && p.invoice_id.len() <= 32, ManifestError::BadId);
                require!(!p.shipment_id.is_empty() && p.shipment_id.len() <= 32, ManifestError::BadId);
                require!(!p.carrier_id.is_empty() && p.carrier_id.len() <= 32, ManifestError::BadId);
                require!(p.amount_base_units > 0, ManifestError::Overpay);
                require!(ctx.accounts.carrier.owner == ctx.program_id, ManifestError::BadCarrier);
                require!(ctx.accounts.agreement.owner == ctx.program_id, ManifestError::BadAgreement);
                let (carrier_pda, _) = Pubkey::find_program_address(&[CARRIER_SEED, p.carrier_id.as_bytes()], ctx.program_id);
                let (agreement_pda, _) = Pubkey::find_program_address(&[AGREEMENT_SEED, p.shipment_id.as_bytes()], ctx.program_id);
                require_keys_eq!(ctx.accounts.carrier.key(), carrier_pda, ManifestError::BadCarrier);
                require_keys_eq!(ctx.accounts.agreement.key(), agreement_pda, ManifestError::BadAgreement);
                let carrier = Carrier::try_deserialize(&mut &ctx.accounts.carrier.try_borrow_data()?[..])?;
                let agreement = Agreement::try_deserialize(&mut &ctx.accounts.agreement.try_borrow_data()?[..])?;
                require!(carrier.carrier_id == p.carrier_id, ManifestError::BadCarrier);
                require!(agreement.shipment_id == p.shipment_id && agreement.carrier_id == p.carrier_id, ManifestError::BadAgreement);
                require_keys_eq!(p.recipient, carrier.payout_wallet, ManifestError::WrongRecipient);
                let max_base = (agreement.agreed_price_base_units as u128)
                    .checked_add(agreement.surcharge_cap_total as u128)
                    .and_then(|x| x.checked_mul(102))
                    .ok_or(ManifestError::Overpay)? / 100;
                require!((p.amount_base_units as u128) <= max_base, ManifestError::Overpay);
                require_keys_eq!(ctx.accounts.recipient_token.mint, config.usdc_mint, ManifestError::WrongRecipient);
                require_keys_eq!(ctx.accounts.recipient_token.owner, p.recipient, ManifestError::WrongRecipient);
                require_keys_eq!(ctx.accounts.recipient_token.key(), get_associated_token_address(&p.recipient, &config.usdc_mint), ManifestError::WrongRecipient);

                let (invoice_pda, bump) = Pubkey::find_program_address(&[INVOICE_SEED, p.invoice_id.as_bytes()], ctx.program_id);
                require_keys_eq!(ctx.accounts.invoice.key(), invoice_pda, ManifestError::BadInvoice);
                require!(ctx.accounts.invoice.lamports() == 0, ManifestError::AlreadyPaid);
                let space = 8 + 32;
                let rent = Rent::get()?.minimum_balance(space);
                let bump_seed = [bump];
                invoke_signed(
                    &system_instruction::create_account(
                        &ctx.accounts.payer.key(), &invoice_pda, rent, space as u64, ctx.program_id,
                    ),
                    &[
                        ctx.accounts.payer.to_account_info(),
                        ctx.accounts.invoice.to_account_info(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                    &[&[INVOICE_SEED, p.invoice_id.as_bytes(), &bump_seed]],
                )?;
                let invoice = Invoice { receipt_hash };
                invoice.try_serialize(&mut &mut ctx.accounts.invoice.try_borrow_mut_data()?[..])?;

                let vault_bump = [ctx.bumps.vault_authority];
                let signer_seeds: &[&[&[u8]]] = &[&[VAULT_SEED, &vault_bump]];
                let cpi = Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.recipient_token.to_account_info(),
                    authority: ctx.accounts.vault_authority.to_account_info(),
                };
                token::transfer(CpiContext::new_with_signer(ctx.accounts.token_program.key(), cpi, signer_seeds), p.amount_base_units)?;
            }
        } else {
            require!(payment.is_none(), ManifestError::BadDecision);
        }

        config.last_receipt_hash = receipt_hash;
        Ok(())
    }
}

fn read_u16(data: &[u8], offset: usize) -> Result<usize> {
    let bytes = data.get(offset..offset + 2).ok_or(ManifestError::BadSignatureInstruction)?;
    Ok(u16::from_le_bytes([bytes[0], bytes[1]]) as usize)
}

fn verify_preceding_ed25519(instructions: &AccountInfo, key: &Pubkey, message: &[u8; 32]) -> Result<()> {
    require_keys_eq!(instructions.key(), instructions_sysvar::ID, ManifestError::BadSignatureInstruction);
    let index = load_current_index_checked(instructions)?;
    require!(index > 0, ManifestError::BadSignatureInstruction);
    let ix = load_instruction_at_checked((index - 1) as usize, instructions)?;
    require_keys_eq!(ix.program_id, ed25519_program::ID, ManifestError::BadSignatureInstruction);
    let d = ix.data.as_slice();
    require!(d.len() >= 16 && d[0] == 1 && d[1] == 0, ManifestError::BadSignatureInstruction);
    let signature_offset = read_u16(d, 2)?;
    let signature_index = read_u16(d, 4)?;
    let key_offset = read_u16(d, 6)?;
    let key_index = read_u16(d, 8)?;
    let message_offset = read_u16(d, 10)?;
    let message_size = read_u16(d, 12)?;
    let message_index = read_u16(d, 14)?;
    require!(signature_index == 0xffff && key_index == 0xffff && message_index == 0xffff, ManifestError::BadSignatureInstruction);
    require!(message_size == 32, ManifestError::BadSignatureInstruction);
    require!(d.get(signature_offset..signature_offset + 64).is_some(), ManifestError::BadSignatureInstruction);
    require!(d.get(key_offset..key_offset + 32) == Some(key.as_ref()), ManifestError::WrongSigner);
    require!(d.get(message_offset..message_offset + 32) == Some(message.as_ref()), ManifestError::WrongMessage);
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct Payment {
    pub invoice_id: String,
    pub shipment_id: String,
    pub carrier_id: String,
    pub recipient: Pubkey,
    pub amount_base_units: u64,
}

#[account]
pub struct Config {
    pub authority: Pubkey,
    pub harness_pubkey: Pubkey,
    pub last_receipt_hash: [u8; 32],
    pub usdc_mint: Pubkey,
    pub require_attestation: bool,
    pub verifier_program: Pubkey,
}
impl Config { pub const SPACE: usize = 8 + 32 + 32 + 32 + 32 + 1 + 32; }

#[account]
pub struct Carrier { pub carrier_id: String, pub payout_wallet: Pubkey }
impl Carrier { pub const SPACE: usize = 8 + 4 + 32 + 32; }

#[account]
pub struct Agreement {
    pub shipment_id: String,
    pub carrier_id: String,
    pub agreed_price_base_units: u64,
    pub surcharge_cap_total: u64,
}
impl Agreement { pub const SPACE: usize = 8 + 4 + 32 + 4 + 32 + 8 + 8; }

#[account]
pub struct Invoice { pub receipt_hash: [u8; 32] }

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(init, payer = authority, space = Config::SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(seeds = [VAULT_SEED], bump)]
    /// CHECK: PDA is only used as the vault token authority.
    pub vault_authority: UncheckedAccount<'info>,
    #[account(init, payer = authority, seeds = [VAULT_TOKEN_SEED], bump, token::mint = mint, token::authority = vault_authority)]
    pub vault: Account<'info, TokenAccount>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Admin<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump, has_one = authority)]
    pub config: Account<'info, Config>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(carrier_id: String)]
pub struct UpsertCarrier<'info> {
    #[account(seeds = [CONFIG_SEED], bump, has_one = authority)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = authority, space = Carrier::SPACE, seeds = [CARRIER_SEED, carrier_id.as_bytes()], bump)]
    pub carrier: Account<'info, Carrier>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(shipment_id: String)]
pub struct UpsertAgreement<'info> {
    #[account(seeds = [CONFIG_SEED], bump, has_one = authority)]
    pub config: Account<'info, Config>,
    #[account(init_if_needed, payer = authority, space = Agreement::SPACE, seeds = [AGREEMENT_SEED, shipment_id.as_bytes()], bump)]
    pub agreement: Account<'info, Agreement>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordReceipt<'info> {
    #[account(mut, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [VAULT_TOKEN_SEED], bump, token::mint = config.usdc_mint, token::authority = vault_authority)]
    pub vault: Account<'info, TokenAccount>,
    #[account(seeds = [VAULT_SEED], bump)]
    /// CHECK: PDA signs only vault transfers.
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: Verified against the carrier PDA and deserialized for ALLOWED payments.
    pub carrier: UncheckedAccount<'info>,
    /// CHECK: Verified against the agreement PDA and deserialized for ALLOWED payments.
    pub agreement: UncheckedAccount<'info>,
    #[account(mut)]
    /// CHECK: Verified against the invoice PDA; initialized on the first ALLOWED payment.
    pub invoice: UncheckedAccount<'info>,
    #[account(mut)]
    pub recipient_token: Account<'info, TokenAccount>,
    /// CHECK: Compared to the configured verifier PDA and owner when required.
    pub attestation: UncheckedAccount<'info>,
    /// CHECK: Address checked in verify_preceding_ed25519.
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum ManifestError {
    #[msg("Invalid ID")]
    BadId,
    #[msg("Invalid decision/payment combination")]
    BadDecision,
    #[msg("Missing or malformed preceding Ed25519 instruction")]
    BadSignatureInstruction,
    #[msg("Ed25519 signer is not the configured harness key")]
    WrongSigner,
    #[msg("Ed25519 message differs from the bound program arguments")]
    WrongMessage,
    #[msg("Receipt chain link does not match")]
    BrokenChain,
    #[msg("Missing or invalid verifier attestation PDA")]
    BadAttestation,
    #[msg("Invalid carrier account")]
    BadCarrier,
    #[msg("Invalid agreement account")]
    BadAgreement,
    #[msg("Payment recipient differs from carrier wallet")]
    WrongRecipient,
    #[msg("Payment exceeds agreement plus surcharge cap and tolerance")]
    Overpay,
    #[msg("Invalid invoice account")]
    BadInvoice,
    #[msg("Invoice already paid")]
    AlreadyPaid,
}
