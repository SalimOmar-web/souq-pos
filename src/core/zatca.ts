// ZATCA e-invoicing Phase 1 (generation phase) helpers for simplified tax invoices.
// The QR carries a Base64 TLV with: 1 seller name, 2 VAT number, 3 timestamp, 4 total incl. VAT, 5 VAT total.
// Phase 2 (integration with FATOORA: UBL XML, cryptographic stamp, CSID, reporting) is NOT implemented here.

const enc = new TextEncoder();

function tlv(tag: number, value: string): Uint8Array {
  const v = enc.encode(value);
  if (v.length > 255) throw new Error('TLV value too long');
  const out = new Uint8Array(v.length + 2);
  out[0] = tag; out[1] = v.length; out.set(v, 2);
  return out;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}

export function phase1Qr(p: { seller: string; vatNo: string; isoTime: string; total: number; vat: number }): string {
  const parts = [
    tlv(1, p.seller), tlv(2, p.vatNo), tlv(3, p.isoTime),
    tlv(4, (p.total / 100).toFixed(2)), tlv(5, (p.vat / 100).toFixed(2)),
  ];
  const len = parts.reduce((a, b) => a + b.length, 0);
  const all = new Uint8Array(len);
  let o = 0;
  for (const p2 of parts) { all.set(p2, o); o += p2.length; }
  return b64(all);
}

export function decodeTlv(base64: string): Record<number, string> {
  const bin = atob(base64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const out: Record<number, string> = {};
  for (let i = 0; i < bytes.length;) {
    const tag = bytes[i], len = bytes[i + 1];
    out[tag] = new TextDecoder().decode(bytes.slice(i + 2, i + 2 + len));
    i += 2 + len;
  }
  return out;
}

/** Saudi VAT registration number: 15 digits, starts and ends with 3. */
export const validVatNo = (v: string) => /^3\d{13}3$/.test(v.trim());

/** ISO-8601 UTC timestamp without milliseconds, as used in the QR */
export const isoUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
