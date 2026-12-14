# AS2 Studio

AS2 Studio is a local prototype for configuring AS2 request matching rules and inspecting request/response exchanges. It uses Node.js, Express, MongoDB, Pug, Vue, and Bootstrap, with OpenSSL for CMS/S/MIME operations.

The working Mendelson demo in this repository has completed both a text payload and a binary file exchange. In each case the app matched the rule, decrypted the inbound S/MIME message, verified the SenderCo signature, returned a signed synchronous MDN, and Mendelson confirmed the MIC matched.

> This is a local prototype, not a production AS2 gateway. Do not expose it to the public internet or commit private keys, certificates, or captured partner traffic.

## What the prototype demonstrates

- Match `POST /as2` requests by AS2-From and AS2-To.
- Select receiver decryption key/certificate and sender signature certificate per rule.
- Decrypt S/MIME CMS envelopes and verify detached MIME signatures.
- Calculate a SHA-1 or SHA-256 MIC based on the inbound MDN request options.
- Return a synchronous signed MDN with a processed or failed disposition.
- Inspect the request and response in the dashboard, with headers in modals and decrypted content in the body viewer.
- Store rules and request events in MongoDB and uploaded files under the local `uploads/` directory.

## Requirements

- Node.js 20 LTS or newer
- MongoDB Community Server
- OpenSSL 3 or newer available as `openssl` on PATH
- For the AS2 client demo: Mendelson Open Source AS2 Community Edition

## Run locally

### macOS / Linux

Start MongoDB using your local installation, then run:

```bash
cp .env.example .env
npm install
npm run dev
```

Open [http://localhost:3100](http://localhost:3100).

### Windows PowerShell

Install Node.js LTS and MongoDB Community Server first. Start the MongoDB Windows service from an elevated PowerShell if it was installed as a service:

```powershell
Start-Service MongoDB
```

If MongoDB is not installed as a service, start it in its own PowerShell window instead:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\as2-studio-mongodb"
mongod --dbpath "$env:USERPROFILE\as2-studio-mongodb"
```

Open another PowerShell window in the cloned project folder:

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

Open [http://localhost:3100](http://localhost:3100). The app uses `mongodb://127.0.0.1:27017/as2_studio` by default; edit `.env` if your MongoDB URI differs.

## Create demo certificates on Windows

The following commands are for **Git Bash** on Windows. Install [Git for Windows](https://git-scm.com/download/win), open Git Bash, and confirm OpenSSL is available:

```bash
openssl version
```

Create one self-signed identity for each AS2 party. These demo certificates are valid for one year. The private keys are deliberately unencrypted to keep the local prototype setup straightforward; protect the files and never commit them.

```bash
mkdir -p ~/as2-demo-certs
cd ~/as2-demo-certs

openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -noenc \
  -keyout sender-private-key.pem \
  -out sender-certificate.pem \
  -subj "/CN=SenderCo/emailAddress=sender@example.test" \
  -addext "keyUsage=digitalSignature"

openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -noenc \
  -keyout receiver-private-key.pem \
  -out receiver-certificate.pem \
  -subj "/CN=DemoReceiver/emailAddress=receiver@example.test" \
  -addext "keyUsage=digitalSignature,keyEncipherment"

chmod 600 sender-private-key.pem receiver-private-key.pem
```

Create PKCS#12 identity files for Mendelson. OpenSSL prompts for an export password for each file; remember the passwords for import into Mendelson.

```bash
openssl pkcs12 -export \
  -inkey sender-private-key.pem \
  -in sender-certificate.pem \
  -out sender-identity.p12

openssl pkcs12 -export \
  -inkey receiver-private-key.pem \
  -in receiver-certificate.pem \
  -out receiver-identity.p12
```

Check the resulting certificate subjects and dates:

```bash
openssl x509 -in sender-certificate.pem -noout -subject -dates
openssl x509 -in receiver-certificate.pem -noout -subject -dates
ls -l
```

If the OpenSSL bundled with Git for Windows does not recognize `-noenc`, update Git for Windows/OpenSSL. On older OpenSSL versions, `-nodes` is the older equivalent.

## Install Mendelson AS2 on Windows

1. Download the Windows installer for the **Mendelson Open Source AS2 Community Edition** from the [official Mendelson Open Source page](https://www.mendelson.de/opensource) or its [SourceForge project files](https://sourceforge.net/projects/mec-as2/files/).
2. Run the downloaded `.exe` installer and follow the setup prompts. Use the bundled Java runtime if the installer offers one.
3. Launch **mendelson opensource AS2** from the Windows Start menu. If the installer version provides a start script instead, use the `.bat` launcher in its installation folder.
4. The steps below use the Mendelson 1.1 interface used in the verified demo. Newer releases may present the same settings in a different layout.

Mendelson is a Java application. If your selected installer does not include a runtime, install a supported Java runtime from a trusted vendor and relaunch it. The Mendelson project describes its community edition and current downloads on its [Open Source page](https://www.mendelson.de/opensource).

## Configure the working Mendelson exchange

### 1. Import the identities

In Mendelson, open **File → Certificates → Import certificate(s)** (wording may differ slightly by release):

- Import `sender-identity.p12` so the SenderCo private key and certificate are available for signing.
- Import `receiver-identity.p12` so the DemoReceiver certificate is available as the remote partner's encryption certificate and for verifying the signed MDN.
- Enter each PKCS#12 export password when prompted.

In AS2 Studio, open **Certificates & files** and upload these PEM files with their matching roles:

| File | Studio role | Purpose |
| --- | --- | --- |
| `receiver-private-key.pem` | Receiver private key | Decrypt incoming AS2 messages |
| `receiver-certificate.pem` | Receiver certificate | Receiver identity and MDN signing |
| `sender-certificate.pem` | Sender certificate | Verify Mendelson's request signature |

The app creates the MDN during each exchange. **Do not upload an MDN file for the live flow.**

### 2. Create the local station in Mendelson

Create or edit a local station with:

- **Name:** `SenderCo`
- **AS2 ID:** `SenderCo`
- **Local station:** On
- **Security private key for outbound signature generation:** SenderCo
- **Send URL is configured on the remote partner**, in the next step.

### 3. Create the Mendelson partner

Create or edit the partner, for example `mendelsontest`, with:

- **AS2 ID:** `DemoReceiver`
- **Address / Send URL:** `http://localhost:3100/as2` when Mendelson and AS2 Studio run on the same Windows machine.
- **Partner certificate (Outbound data encryption):** DemoReceiver
- **Partner certificate (Inbound signature verification):** DemoReceiver. The signed synchronous MDN is signed by AS2 Studio as DemoReceiver, and Mendelson uses this certificate to verify it.
- **Digital signature algorithm:** SHA-1, matching the verified demo.
- **Message encryption algorithm:** 3DES, matching the verified demo.
- **MDN:** Request a synchronous MDN and request a signed receipt using SHA-1.

Save the partner configuration. Use the connection test only as a network reachability check; a successful TCP/HTTP connection alone does not prove AS2 processing works.

If Mendelson runs on a different computer, replace `localhost` with the Windows host's LAN IPv4 address, for example `http://192.168.1.25:3100/as2`. Ensure both computers are on the same trusted local network and that Windows permits the Node.js process to receive private-network connections. Do not expose port 3100 to the public internet.

### 4. Create the matching AS2 Studio rule

Open AS2 Studio at [http://localhost:3100](http://localhost:3100), click **Mock Rules → New Rule**, and configure:

- **Rule name:** `SenderCo inbound`
- **Method:** `POST`
- **Path:** `/as2`
- **AS2-From:** `SenderCo`
- **AS2-To:** `DemoReceiver`
- **Receiver private key:** `receiver-private-key.pem`
- **Receiver certificate:** `receiver-certificate.pem`
- **Sender signature certificate:** `sender-certificate.pem`
- **Response type:** AS2 MDN
- **MDN signing certificate and key:** leave blank to use the receiver identity, or select the receiver certificate/key explicitly.
- **Enabled:** On

Save the rule. Its From and To values must exactly match Mendelson's AS2 IDs.

## Run the demo

1. Confirm MongoDB, AS2 Studio, and Mendelson are running.
2. In AS2 Studio, leave the **Activity** view open. Confirm the `SenderCo inbound` rule is enabled.
3. In Mendelson, select the `mendelsontest` partner and choose **File → Send file to partner**.
4. First select **Send test data** and submit. This sends Mendelson's built-in EDI-Consent sample; it does not require a locally prepared EDI file.
5. In AS2 Studio, open the incoming request row. Show its path, request/response panels, the **View Headers** modals, and expand **AS2 validation and processing**. The decrypted sample should be visible in the request body.
6. Point out the signed MDN response and `processed` disposition. Mendelson should report that the MDN signature verified and the MIC matches.
7. Repeat the send dialog with **Send file** and choose any local text or binary file. The verified demo used a `.txt` test payload and a `.bin` file. AS2 Studio demonstrates AS2 transport, cryptographic processing, and receipts; it does not validate that a payload is a semantically valid X12 or EDIFACT business document.

## Expected successful result

In AS2 Studio's request details:

```text
Rule matched: SenderCo inbound
S/MIME decryption succeeded
Sender signature verified
MIC calculated (sha1)
Signed MDN generated
```

The response is HTTP `200` with a signed `multipart/signed` MDN. Its disposition is `automatic-action/MDN-sent-automatically; processed` and it includes `Received-content-MIC`.

In Mendelson, expect:

```text
Inbound MDN state is [processed].
Digital signature of inbound MDN has been verified successful.
The Message Integrity Code (MIC) matches the sent AS2 message.
```

HTTP `200` indicates the server returned an MDN. The MDN disposition and MIC are what report AS2 processing and integrity results.

## Troubleshooting

- **No matching rule:** Compare the incoming `AS2-From` / `AS2-To` headers with the rule and Mendelson AS2 IDs. Check that the rule is enabled and its path is `/as2`.
- **Connection refused / timeout:** Confirm AS2 Studio is listening on port 3100. Use `localhost` only when both programs run on the same machine; otherwise use the server machine's LAN IP.
- **Decryption failed:** Check that the rule selects DemoReceiver's private key and certificate, and that Mendelson encrypts to the matching DemoReceiver certificate.
- **Sender signature failed:** Check that the rule selects the SenderCo public certificate corresponding to the private key Mendelson uses to sign.
- **Mendelson says the MDN signature is invalid:** In the Mendelson partner's inbound signature verification certificate selection, choose DemoReceiver, which signs the MDN.
- **MDN is processed but MIC does not match:** Keep the same MIC algorithm settings at both ends and inspect whether any intermediary altered the signed MIME content.
- **MongoDB buffering timeout:** Start MongoDB before starting AS2 Studio. The app uses `mongodb://127.0.0.1:27017/as2_studio` by default.

## Local data and configuration

- `.env` contains local settings and is ignored by Git. See `.env.example`.
- `uploads/` contains uploaded identities and request-related files and is ignored by Git.
- MongoDB database name defaults to `as2_studio`.
- `PORT` defaults to `3100`; `PUBLIC_BASE_URL` defaults to `http://localhost:3100`.

## License and Mendelson

Mendelson AS2 Community Edition is a separate project with its own license and download terms. See the [Mendelson Open Source page](https://www.mendelson.de/opensource) and [Mendelson AS2 on SourceForge](https://sourceforge.net/projects/mec-as2/).
