// @phala/dcap-qvl require()s Node's "crypto". An empty module has no
// X509Certificate, so crypto-compat.js takes its browser path (elliptic / hash.js).
module.exports = {};
