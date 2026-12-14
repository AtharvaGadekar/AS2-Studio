const path = require('path');
const fs = require('fs');
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const { simpleParser } = require('mailparser');
const { execFile } = require('child_process');
const { promisify } = require('util');
const os = require('os');
const crypto = require('crypto');
const execFileAsync = promisify(execFile);

require('dotenv').config();
const app = express();
const port = Number(process.env.PORT || 3100);
const uploadsDir = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

app.set('view engine', 'pug');
app.set('views', path.join(__dirname, '..', 'views'));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/vendor/bootstrap', express.static(path.join(__dirname, '..', 'node_modules/bootstrap/dist')));
app.use('/vendor/vue.global.prod.js', express.static(path.join(__dirname, '..', 'node_modules/vue/dist/vue.global.prod.js')));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

const memory = { rules: [], events: [] };
let Rule;
let Event;
try {
  const ruleSchema = new mongoose.Schema({
    name: { type: String, required: true }, enabled: { type: Boolean, default: true },
    path: { type: String, default: '/as2' }, method: { type: String, default: 'POST' },
    as2From: String, as2To: String, responseMode: { type: String, default: 'mdn' },
    status: { type: Number, default: 200 }, responseBody: String,
    receiverKeyId: String, receiverCertId: String, senderCertId: String, mdnKeyId: String, mdnCertId: String,
    createdAt: { type: Date, default: Date.now }
  });
  const eventSchema = new mongoose.Schema({ path: String, method: String, headers: mongoose.Schema.Types.Mixed, body: String, status: Number, processingStatus: Number, httpStatus: Number, responseHeaders: mongoose.Schema.Types.Mixed, responseBody: String, matchedRule: String, steps: [String], extracted: String, createdAt: { type: Date, default: Date.now } });
  Rule = mongoose.model('Rule', ruleSchema);
  Event = mongoose.model('Event', eventSchema);
} catch (err) { console.warn('Mongo models unavailable; using in-memory store:', err.message); }

async function listRules() { return Rule ? Rule.find().sort({ createdAt: -1 }).lean() : memory.rules; }
async function addRule(data) { return Rule ? Rule.create(data) : (memory.rules.unshift({ ...data, _id: Date.now().toString(), createdAt: new Date() }), memory.rules[0]); }
async function listEvents() { return Event ? Event.find().sort({ createdAt: -1 }).limit(100).lean() : memory.events.slice(0, 100); }
async function addEvent(data) { return Event ? Event.create(data) : (memory.events.unshift({ ...data, _id: Date.now().toString(), createdAt: new Date() }), memory.events[0]); }
function ruleFileFields(body) { return Object.fromEntries(['receiverKeyId','receiverCertId','senderCertId','mdnKeyId','mdnCertId'].map(key => [key, body[key] || ''])); }

function splitSignedMimeEntity(message, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const delimiters = [];
  let cursor = 0;
  while ((cursor = message.indexOf(delimiter, cursor)) !== -1) {
    const atLineStart = cursor === 0 || message[cursor - 1] === 0x0a;
    const after = cursor + delimiter.length;
    const isClosing = message.subarray(after, after + 2).equals(Buffer.from('--'));
    const next = message[after];
    if (atLineStart && (isClosing || next === 0x0a || (next === 0x0d && message[after + 1] === 0x0a))) {
      let bodyStart = after;
      if (message[bodyStart] === 0x0d && message[bodyStart + 1] === 0x0a) bodyStart += 2;
      else if (message[bodyStart] === 0x0a) bodyStart += 1;
      delimiters.push({ start: cursor, bodyStart, closing: isClosing });
      cursor = bodyStart;
    } else cursor = after;
  }
  const opening = delimiters.filter((item) => !item.closing);
  if (opening.length < 2) throw new Error('Signed MIME message does not contain both signed content and signature parts.');
  const extractPart = (index) => {
    const start = opening[index].bodyStart;
    const next = delimiters.find((item) => item.start > start);
    if (!next) throw new Error('Signed MIME part boundary is incomplete.');
    let end = next.start;
    // The CRLF immediately before a multipart delimiter belongs to the
    // delimiter framing, not to the signed MIME entity.
    if (end >= 2 && message[end - 2] === 0x0d && message[end - 1] === 0x0a) end -= 2;
    else if (end >= 1 && message[end - 1] === 0x0a) end -= 1;
    return message.subarray(start, end);
  };
  return [extractPart(0), extractPart(1)];
}

function splitMimeHeaders(part) {
  let split = part.indexOf(Buffer.from('\r\n\r\n'));
  let separatorLength = 4;
  if (split < 0) { split = part.indexOf(Buffer.from('\n\n')); separatorLength = 2; }
  if (split < 0) throw new Error('Signed MIME signature part has no header/body separator.');
  return { headers: part.subarray(0, split).toString('latin1'), body: part.subarray(split + separatorLength) };
}

function getMimeHeaderValue(message, headerName) {
  let end = message.indexOf(Buffer.from('\r\n\r\n'));
  if (end < 0) end = message.indexOf(Buffer.from('\n\n'));
  if (end < 0) return '';
  const lines = message.subarray(0, end).toString('latin1').split(/\r?\n/);
  const headers = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1] += ` ${line.trim()}`;
    else headers.push(line);
  }
  const prefix = `${headerName.toLowerCase()}:`;
  const line = headers.find((item) => item.toLowerCase().startsWith(prefix));
  return line ? line.slice(prefix.length).trim() : '';
}

function decodeMimeBody(headers, body) {
  const transferEncoding = headers.match(/^Content-Transfer-Encoding:\s*([^\r\n]+)/im)?.[1]?.trim().toLowerCase();
  if (transferEncoding === 'base64') return Buffer.from(body.toString('ascii').replace(/\s+/g, ''), 'base64');
  if (transferEncoding === 'quoted-printable') {
    const qp = body.toString('latin1').replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(qp, 'latin1');
  }
  return body;
}

app.get('/', async (_req, res) => res.render('index', { rules: await listRules(), events: await listEvents(), endpoint: `${process.env.PUBLIC_BASE_URL || `http://localhost:${port}`}/as2` }));
app.get('/api/rules', async (_req, res) => res.json(await listRules()));
app.post('/api/rules', async (req, res) => {
  const rule = await addRule({ ...ruleFileFields(req.body), name: req.body.name || 'Untitled rule', path: req.body.path || '/as2', method: req.body.method || 'POST', as2From: req.body.as2From || '', as2To: req.body.as2To || '', responseMode: req.body.responseMode || 'mdn', status: Number(req.body.status || 200), responseBody: req.body.responseBody || '' });
  res.status(201).json(rule);
});
app.put('/api/rules/:id', async (req, res) => {
  const updates = { ...ruleFileFields(req.body), name: req.body.name || 'Untitled rule', path: req.body.path || '/as2', method: req.body.method || 'POST', as2From: req.body.as2From || '', as2To: req.body.as2To || '', responseMode: req.body.responseMode || 'mdn', status: Number(req.body.status || 200), responseBody: req.body.responseBody || '', enabled: req.body.enabled !== false };
  const rule = await Rule.findByIdAndUpdate(req.params.id, updates, { new: true }).lean();
  if (!rule) return res.status(404).json({ error: 'Rule not found' });
  res.json(rule);
});
app.delete('/api/rules/:id', async (req, res) => {
  const rule = await Rule.findByIdAndDelete(req.params.id);
  if (!rule) return res.status(404).json({ error: 'Rule not found' });
  res.status(204).end();
});
app.get('/api/events', async (_req, res) => res.json(await listEvents()));
app.get('/api/events/:id', async (req, res) => {
  const events = await listEvents(); const event = events.find((item) => String(item._id) === req.params.id);
  if (!event) return res.status(404).json({ error: 'Request not found' });
  res.json(event);
});

const upload = multer({ dest: uploadsDir, limits: { fileSize: 25 * 1024 * 1024 } });
const storedFiles = new Map();
const filesById = new Map();
for (const item of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
  if (item.isFile() && item.name.endsWith('.meta.json')) {
    try { const meta = JSON.parse(fs.readFileSync(path.join(uploadsDir, item.name), 'utf8')); const entry = { ...meta, path: path.join(uploadsDir, meta.diskName) }; filesById.set(entry.id, entry); storedFiles.set(meta.role, entry); } catch {}
  }
}
app.get('/api/files', (_req, res) => res.json([...filesById.values()].map(({ id, name, size, role }) => ({ id, name, size, role }))));
app.post('/api/files', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a file to upload' });
  const role = req.body.role || 'message';
  const entry = { id: req.file.filename, name: req.file.originalname, size: req.file.size, role, diskName: req.file.filename, path: req.file.path };
  storedFiles.set(role, entry); filesById.set(entry.id, entry);
  fs.writeFileSync(path.join(uploadsDir, `${entry.id}.meta.json`), JSON.stringify({ id: entry.id, name: entry.name, size: entry.size, role, diskName: entry.diskName }));
  res.status(201).json({ id: entry.id, name: entry.name, size: entry.size, role });
});

app.post('/as2', express.raw({ type: '*/*', limit: '25mb' }), async (req, res) => {
  const headers = Object.fromEntries(Object.entries(req.headers).map(([key, value]) => [key, String(value)]));
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const rules = await listRules();
  const rule = rules.find((candidate) => candidate.enabled !== false && (candidate.path || '/as2') === req.path && (candidate.method || 'POST').toUpperCase() === req.method.toUpperCase() && (!candidate.as2From || candidate.as2From === req.get('AS2-From')) && (!candidate.as2To || candidate.as2To === req.get('AS2-To')));
  const receiverKey = filesById.get(rule?.receiverKeyId) || storedFiles.get('receiver-private-key');
  const receiverCert = filesById.get(rule?.receiverCertId) || storedFiles.get('receiver-certificate');
  const senderCert = filesById.get(rule?.senderCertId) || storedFiles.get('sender-certificate');
  const mdnKey = filesById.get(rule?.mdnKeyId) || storedFiles.get('mdn-private-key') || receiverKey;
  const mdnCert = filesById.get(rule?.mdnCertId) || storedFiles.get('mdn-certificate') || receiverCert;
  let status = 200; let responseBody = ''; let responseType = 'multipart/report; report-type=disposition-notification';
  const steps = []; let extracted = ''; let msgId = req.get('Message-ID') || `<${crypto.randomUUID()}@as2-studio.local>`;
  let disposition = 'automatic-action/MDN-sent-automatically; processed';
  let mic = '';
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'as2-'));
  const inputPath = path.join(tmp, 'inbound.mime');
  try {
    if (!rule) throw new Error('No matching rule for this HTTP path/method and AS2-From/AS2-To.');
    steps.push(`Rule matched: ${rule.name}`);
    if (!receiverKey || !receiverCert) throw new Error('Upload the receiver private key and receiver certificate in Certificates & files.');
    await fs.promises.writeFile(inputPath, raw);
    let content = raw;
    if (/pkcs7-mime|x-pkcs7-mime/i.test(req.get('content-type') || '') || raw.toString('latin1',0,120).includes('PKCS7')) {
      const decrypted = path.join(tmp, 'decrypted.mime');
      // AS2 HTTP carries the MIME Content-Type in HTTP headers; the entity body
      // for application/pkcs7-mime is usually the raw DER CMS object, not a
      // complete RFC 5322 message with its own Content-Type header.
      const args = ['smime','-decrypt','-in',inputPath,'-inform','DER','-recip',receiverCert.path,'-inkey',receiverKey.path,'-out',decrypted];
      await execFileAsync(process.env.OPENSSL_BIN || 'openssl', args);
      content = await fs.promises.readFile(decrypted); steps.push('S/MIME decryption succeeded');
    }
    const mime = await simpleParser(content);
    msgId = req.get('Message-ID') || mime.messageId || msgId;
    let signed = /multipart\/signed/i.test(mime.headers.get('content-type')?.value || '');
    if (signed) {
      if (!senderCert) throw new Error('Upload the sender certificate to verify the message signature.');
      // Keep the original header value, including MIME parameters such as
      // boundary. mailparser exposes these separately from its .value field.
      const contentType = getMimeHeaderValue(content, 'content-type');
      const boundary = contentType.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
      if (!boundary) throw new Error('Signed MIME message has no multipart boundary.');
      const [signedPart, signaturePart] = splitSignedMimeEntity(content, boundary[1] || boundary[2]);
      const signatureMime = splitMimeHeaders(signaturePart);
      const signatureBytes = decodeMimeBody(signatureMime.headers, signatureMime.body);
      const signedPath = path.join(tmp, 'signed-content.mime');
      const signaturePath = path.join(tmp, 'signature.der');
      const verifiedPath = path.join(tmp, 'verified.mime');
      await Promise.all([
        fs.promises.writeFile(signedPath, signedPart),
        fs.promises.writeFile(signaturePath, signatureBytes)
      ]);
      // Verify the detached CMS signature against the exact first MIME entity.
      // The S/MIME wrapper can normalize mixed LF/CRLF content from some AS2
      // clients before hashing it, even though the CMS signature is over the
      // original MIME entity bytes. Passing detached content explicitly keeps
      // signature verification byte-for-byte.
      await execFileAsync(process.env.OPENSSL_BIN || 'openssl', ['cms','-verify','-binary','-inform','DER','-in',signaturePath,'-content',signedPath,'-noverify','-nointern','-certfile',senderCert.path,'-out',verifiedPath]);
      content = await fs.promises.readFile(verifiedPath); steps.push('Sender signature verified');
    } else steps.push('Message was not signed');
    const doc = await simpleParser(content);
    extracted = doc.text || doc.html || content.toString('utf8');
    const micAlgo = (req.get('Disposition-Notification-Options') || '').match(/sha-?256/i) ? 'sha256' : 'sha1';
    const digest = crypto.createHash(micAlgo).update(content).digest('base64');
    mic = `${digest}, ${micAlgo}`;
    steps.push(`MIC calculated (${micAlgo})`);
  } catch (error) {
    status = 400; disposition = 'automatic-action/MDN-sent-automatically; failed';
    steps.push(`Validation failed: ${error.message}`);
  }
  const mdn = `Reporting-UA: AS2 Studio\r\nOriginal-Recipient: rfc822; ${req.get('AS2-To') || 'unknown'}\r\nFinal-Recipient: rfc822; ${req.get('AS2-To') || 'unknown'}\r\nOriginal-Message-ID: ${msgId}\r\nDisposition: ${disposition}${mic ? `\r\nReceived-content-MIC: ${mic}` : ''}\r\n`;
  const boundary = `as2_${crypto.randomBytes(12).toString('hex')}`;
  const report = `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"\r\nMIME-Version: 1.0\r\n\r\n--${boundary}\r\nContent-Type: text/plain; charset=us-ascii\r\n\r\n${status < 400 ? 'Your message has been received and processed.' : 'Message processing failed.'}\r\n\r\n--${boundary}\r\nContent-Type: message/disposition-notification\r\n\r\n${mdn}\r\n--${boundary}--\r\n`;
  const wantsSigned = /signed-receipt-protocol\s*=\s*optional\s*,\s*pkcs7-signature/i.test(req.get('Disposition-Notification-Options') || '');
  if (wantsSigned && mdnKey && mdnCert) {
    try {
      const mdnFile = path.join(tmp, 'mdn.mime'); const signedFile = path.join(tmp, 'mdn-signed.mime');
      await fs.promises.writeFile(mdnFile, report);
      await execFileAsync(process.env.OPENSSL_BIN || 'openssl', ['smime','-sign','-in',mdnFile,'-signer',mdnCert.path,'-inkey',mdnKey.path,'-out',signedFile,'-outform','SMIME','-md', /sha-?256/i.test(req.get('Disposition-Notification-Options') || '') ? 'sha256' : 'sha1']);
      const signedMessage = await fs.promises.readFile(signedFile, 'utf8');
      const separator = signedMessage.match(/\r?\n\r?\n/);
      if (!separator || separator.index === undefined) throw new Error('OpenSSL produced an invalid signed MDN MIME message');
      const mimeHeaders = signedMessage.slice(0, separator.index);
      responseBody = signedMessage.slice(separator.index + separator[0].length);
      responseType = mimeHeaders.match(/^Content-Type:\s*(.+)$/im)?.[1] || 'multipart/signed; protocol="application/pkcs7-signature"; micalg=sha1';
      steps.push('Signed MDN generated');
    } catch (error) { status = 500; responseBody = report; responseType = 'multipart/report; report-type=disposition-notification'; steps.push(`MDN signing failed: ${error.message}`); }
  } else { responseBody = report; responseType = 'multipart/report; report-type=disposition-notification'; if (wantsSigned) steps.push('Signed MDN requested but MDN signing identity is missing'); }
  // Return the transport-level success for a syntactically generated MDN.
  // AS2 processing success/failure is conveyed by the MDN Disposition field,
  // not by turning every negative receipt into an HTTP 400.
  const httpStatus = 200;
  const responseHeaders = { 'content-type': responseType, 'as2-from': req.get('AS2-To') || '', 'as2-to': req.get('AS2-From') || '' };
  await addEvent({ path: req.originalUrl, method: req.method, headers, body: raw.toString('base64'), status: httpStatus, processingStatus: status, httpStatus, responseHeaders, responseBody, matchedRule: rule?.name || 'No matching rule', steps, extracted });
  await fs.promises.rm(tmp, { recursive: true, force: true });
  res.status(httpStatus).set('Content-Type', responseType).set('AS2-From', req.get('AS2-To') || '').set('AS2-To', req.get('AS2-From') || '').send(responseBody);
});

app.get('/events', async (_req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const send = async () => res.write(`data: ${JSON.stringify(await listEvents())}\n\n`);
  await send(); const timer = setInterval(send, 2000); res.on('close', () => clearInterval(timer));
});

async function start() {
  const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/as2_studio';
  try {
    await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
    await Rule.updateOne({ name: '__as2_studio_init__' }, { $setOnInsert: { name: '__as2_studio_init__', enabled: false, path: '/__internal', method: 'POST' } }, { upsert: true });
    await Rule.deleteOne({ name: '__as2_studio_init__' });
    console.log(`Connected to MongoDB database: ${mongoose.connection.name}`);
  } catch (error) {
    console.error(`Could not connect to MongoDB at ${mongoUri}: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  app.listen(port, () => console.log(`AS2 Studio listening on http://localhost:${port}`));
}
start().catch((error) => { console.error(error.message); process.exitCode = 1; });
