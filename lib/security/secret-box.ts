import crypto from "crypto";

const PREFIX = "enc:v1:";

function deriveKey(): Buffer {
  const raw =
    process.env.CONNECTOR_SECRET_KEY ||
    process.env.NEXTAUTH_SECRET ||
    "debitboard-dev-fallback-secret-key-change-in-prod";
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

/**
 * Criptografa segredo com AES-256-GCM (alinhado ao padrão FIPS 140-3).
 */
export function encryptSecret(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith(PREFIX)) return trimmed;

  const key = deriveKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(trimmed, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

/**
 * Descriptografa segredo AES-256-GCM; retorna texto puro para valores legados não prefixados.
 */
export function decryptSecret(ciphertext?: string | null): string {
  if (!ciphertext) return "";
  if (!ciphertext.startsWith(PREFIX)) return ciphertext;

  const parts = ciphertext.slice(PREFIX.length).split(":");
  if (parts.length !== 3) return "";

  try {
    const [ivB64, tagB64, dataB64] = parts;
    const key = deriveKey();
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const data = Buffer.from(dataB64, "base64");

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

/**
 * Mascara credencial para exibição segura na UI (ISO 27001).
 */
export function maskSecret(plaintext?: string | null): string {
  if (!plaintext) return "";
  const clean = plaintext.startsWith(PREFIX) ? decryptSecret(plaintext) : plaintext;
  if (!clean) return "";
  if (clean.length <= 4) return "••••";
  return `••••${clean.slice(-4)}`;
}
