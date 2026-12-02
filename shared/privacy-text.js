// Defense in depth, not a guarantee of detecting every sensitive value.
export function scrubSensitiveText(value) {
  let redactions=0;
  const replace=()=>{redactions++;return "[REDACTED]";};
  const text=String(value||"")
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,replace)
    .replace(/\b(?:gsk_[A-Za-z0-9]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,})\b/g,replace)
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]{10,}/gi,replace)
    .replace(/\b(?:password|passwd|api[_-]?key|access[_-]?token|session[_-]?cookie)\s*[:=]\s*(['"])[^'"\r\n]{1,2000}\1/gi,replace)
    .replace(/\b\d{5}-\d{7}-\d\b/g,replace)
    .replace(/\b(?:otp|verification code|one[- ]time code)\s*[:=]?\s*\d{4,8}\b/gi,replace);
  return {text,redactions};
}
