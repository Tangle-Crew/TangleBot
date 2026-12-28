const crypto = require('crypto');
const http = require('./http');

// Proof images for bank entries: checked from the Discord attachment, then downloaded and hashed so
// the bytes can be saved in the database.

const MAX_PROOF_BYTES = 8 * 1024 * 1024;
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const DOWNLOAD_TIMEOUT_MS = 30_000;

// The image type the bytes start with, or null.
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('latin1', 0, 6) === 'GIF87a' || buf.toString('latin1', 0, 6) === 'GIF89a') return 'image/gif';
  return null;
}

// The attachment's type without parameters ("image/png; x=y" -> "image/png"), lower case.
function baseType(contentType) {
  return String(contentType ?? '').split(';')[0].trim().toLowerCase();
}

// Why an attachment can't be used as proof, or null if it can. Reads only what Discord reports.
function proofProblem(attachment) {
  const name = attachment?.name ?? 'the file';
  if (!ALLOWED_TYPES.includes(baseType(attachment?.contentType))) {
    return `${name} isn't a PNG, JPEG, WEBP or GIF image.`;
  }
  if (!(attachment.size > 0)) return `${name} is empty.`;
  if (attachment.size > MAX_PROOF_BYTES) return `${name} is over 8 MB.`;
  return null;
}

// The plain details kept from a Discord attachment until it is downloaded.
function describeAttachment(attachment) {
  return { name: attachment.name, url: attachment.url, contentType: baseType(attachment.contentType), size: attachment.size };
}

// Downloads an attachment ({ name, url, contentType, size }) and checks the bytes are the image it
// claims. Returns { filename, contentType, sizeBytes, sha256, data }. Throws with a message for the user.
async function downloadProof(attachment, { get = http.get } = {}) {
  let response;
  try {
    response = await get(attachment.url, { responseType: 'arraybuffer', timeout: DOWNLOAD_TIMEOUT_MS });
  } catch (err) {
    throw new Error(`Could not download ${attachment.name}: ${err.message}`);
  }
  const data = Buffer.from(response.data);
  if (!data.length) throw new Error(`${attachment.name} is empty.`);
  if (data.length > MAX_PROOF_BYTES) throw new Error(`${attachment.name} is over 8 MB.`);
  const contentType = sniffImageType(data);
  if (!contentType) throw new Error(`${attachment.name} isn't a PNG, JPEG, WEBP or GIF image.`);
  return {
    filename: String(attachment.name || 'proof').slice(0, 200),
    contentType,
    sizeBytes: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
    data,
  };
}

module.exports = { MAX_PROOF_BYTES, proofProblem, describeAttachment, downloadProof };
