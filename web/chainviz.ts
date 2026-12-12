// Downward receipt chain. Every row shows the hash that arrived with that receipt.
// A broken check opens the link under that row. Nothing here invents a hash or a transaction.

export type VizNode = {
  decision: "ALLOWED" | "BLOCKED" | "HELD" | "INVALID";
  broken: boolean;
  label: string;
  hash: string | null;
  tool: string;
  line: number;
  anchorTx: string | null;
};
type Viz = { setNodes(nodes: VizNode[]): void; highlight(i: number | null): void; destroy(): void };

const HASH = /^[0-9a-f]{64}$/i;
const TX = /^[1-9A-HJ-NP-Za-km-z]{32,128}$/;

function realHash(h: string | null): string {
  return h && HASH.test(h) ? h : "unreadable";
}
function realTx(tx: string | null): string | null {
  return tx && TX.test(tx) ? tx : null;
}

export function createChainViz(root: HTMLElement, opts: { onHover(i: number | null): void; onClick(i: number): void; reducedMotion: boolean }): Viz {
  let nodes: VizNode[] = [];
  let contentSig = "";
  let brokenSig = "";
  let hover: number | null = null;
  let hot: number | null = null;
  let step = -1;
  let walked = false;
  let timer = 0;

  const head = document.createElement("div");
  head.className = "chain-head";
  head.textContent = "Chain order · full receipt hash";
  root.replaceChildren(head);

  const focus = () => (hot !== null ? hot : step >= 0 ? step : null);

  function scrollToIndex(i: number, behavior: ScrollBehavior) {
    const el = root.querySelector<HTMLElement>(`.chain-node[data-i="${i}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
    const dest = Math.max(0, top - (root.clientHeight - el.offsetHeight) / 2);
    root.scrollTo({ top: dest, behavior });
  }

  function applyState() {
    const on = focus();
    root.querySelectorAll<HTMLButtonElement>(".chain-node").forEach((b) => {
      const i = Number(b.dataset.i);
      const nd = nodes[i];
      if (!nd) return;
      b.className = `chain-node ${nd.decision.toLowerCase()}${nd.broken ? " broken" : ""}${on === i ? " on" : ""}`;
      const dec = b.querySelector(".cn-dec");
      if (dec) {
        dec.className = `cn-dec ${nd.decision.toLowerCase()}`;
        dec.textContent = nd.decision;
      }
    });
    root.querySelectorAll<HTMLElement>(".cn-link").forEach((link) => {
      const i = Number(link.dataset.i);
      const nd = nodes[i];
      if (!nd) return;
      const intact = !nd.broken;
      const lit = on !== null && on === i + 1 && intact;
      link.className = `cn-link${intact ? " intact" : " broken"}${lit ? " lit" : ""}`;
    });
  }

  function buttonFor(nd: VizNode, i: number): HTMLButtonElement {
    const hash = realHash(nd.hash);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chain-node";
    b.dataset.i = String(i);
    b.title = hash === "unreadable" ? "No receipt hash on this line" : hash;
    b.setAttribute("aria-label", `Receipt ${nd.line}, ${nd.decision}, ${nd.tool}, hash ${hash}`);

    const top = document.createElement("span");
    top.className = "cn-top";
    const line = document.createElement("span");
    line.className = "cn-line";
    line.textContent = `#${nd.line}`;
    const dec = document.createElement("span");
    dec.className = "cn-dec";
    dec.textContent = nd.decision;
    const tool = document.createElement("span");
    tool.className = "cn-tool";
    tool.textContent = nd.tool || "unreadable";
    top.append(line, dec, tool);

    const code = document.createElement("code");
    code.className = "cn-hash";
    code.textContent = hash;
    b.append(top, code);

    const tx = realTx(nd.anchorTx);
    if (tx) {
      const anchor = document.createElement("span");
      anchor.className = "cn-tx";
      anchor.title = tx;
      anchor.textContent = `anchor ${tx.slice(0, 8)}…${tx.slice(-8)}`;
      b.append(anchor);
    }
    return b;
  }

  function renderList() {
    const list = document.createElement("ol");
    list.className = "chain";
    nodes.forEach((nd, i) => {
      const li = document.createElement("li");
      li.append(buttonFor(nd, i));
      if (i < nodes.length - 1) {
        const link = document.createElement("div");
        link.className = "cn-link";
        link.dataset.i = String(i);
        link.setAttribute("aria-hidden", "true");
        li.append(link);
      }
      list.append(li);
    });
    root.replaceChildren(head, list);
    applyState();
  }

  function stopWalk() {
    if (timer) window.clearInterval(timer);
    timer = 0;
    step = -1;
  }

  function startWalk() {
    if (opts.reducedMotion || walked || nodes.length < 2) {
      walked = true;
      return;
    }
    walked = true;
    step = 0;
    applyState();
    scrollToIndex(0, "auto");
    timer = window.setInterval(() => {
      step += 1;
      if (step >= nodes.length) {
        stopWalk();
        applyState();
        root.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      applyState();
      scrollToIndex(step, "auto");
    }, 380);
  }

  const onClick = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".chain-node");
    if (!b || b.dataset.i == null) return;
    stopWalk();
    applyState();
    opts.onClick(Number(b.dataset.i));
  };
  const onOver = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>(".chain-node");
    const i = b?.dataset.i != null ? Number(b.dataset.i) : null;
    if (i === hover) return;
    hover = i;
    if (i !== null && timer) {
      stopWalk();
      applyState();
    }
    opts.onHover(i);
  };
  const onLeave = () => {
    if (hover === null) return;
    hover = null;
    opts.onHover(null);
  };
  root.addEventListener("click", onClick);
  root.addEventListener("mouseover", onOver);
  root.addEventListener("mouseleave", onLeave);

  return {
    setNodes(n) {
      const next = n.map((x) => [x.line, x.decision, x.hash ?? "", x.tool, x.anchorTx ?? ""].join("\u001f")).join("\n");
      const bits = n.map((x) => (x.broken ? "1" : "0")).join("");
      const first = !contentSig && !!next;
      nodes = n;
      if (next !== contentSig) {
        contentSig = next;
        brokenSig = bits;
        const prev = root.scrollTop;
        renderList();
        root.scrollTop = prev;
        if (first) startWalk();
      } else if (bits !== brokenSig) {
        brokenSig = bits;
        applyState();
      }
    },
    highlight(i) {
      hot = i;
      if (i !== null && timer) stopWalk();
      applyState();
      if (i !== null) scrollToIndex(i, opts.reducedMotion ? "auto" : "smooth");
    },
    destroy() {
      stopWalk();
      root.removeEventListener("click", onClick);
      root.removeEventListener("mouseover", onOver);
      root.removeEventListener("mouseleave", onLeave);
      root.replaceChildren();
    },
  };
}
