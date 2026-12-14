// --- PII masking (server-side, before anything leaves the machine) -------
// Digits in Indian scripts (e.g. Devanagari ४, Tamil ௪, Bengali ৪) are converted to 0-9 first, so numbers in any script get masked.
const DIGIT_ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66];
const asciiDigits = (s: string) => s.replace(/\p{Nd}/gu, (d) => {
  const cp = d.codePointAt(0)!; const z = DIGIT_ZEROS.find((z0) => cp >= z0 && cp <= z0 + 9);
  return z === undefined ? d : String(cp - z);
});
export function maskPII(text: string): { text: string; found: string[] } {
  const found = new Set<string>();
  let t = asciiDigits(text);
  const rules: [string, RegExp][] = [
    ['card number', /\b(?:\d[ -]?){15,18}\d\b/g],
    ['Aadhaar number', /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g],
    ['PAN', /\b[A-Z]{5}\d{4}[A-Z]\b/gi],
    ['account number', /\b\d{9,18}\b/g],
    ['OTP/PIN/CVV', /\b(otp|pin|cvv|mpin|password|passcode)\b[^\d\n]{0,15}\d{3,8}\b/gi],
  ];
  for (const [label, re] of rules) {
    t = t.replace(re, (m) => { found.add(label); return `[${label} hidden]`; });
  }
  return { text: t, found: [...found] };
}

