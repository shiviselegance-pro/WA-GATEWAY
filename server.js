const express = require('express');
const cors = require('cors');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcodeTerminal = require('qrcode-terminal'); // terminal me QR (backup)
const QRCode = require('qrcode');                  // browser me QR image ke liye

const app = express();
app.use(cors());
app.use(express.json());

// ⚡ SECURITY TOKEN (Firebase aur Gateway ke beech ka secret password)
const SECRET_TOKEN = process.env.SECRET_TOKEN || "ARES_SECRET_WA_KEY_2026";

// ⚡ STATE TRACKING
let isReady = false;
let isInitializing = false;
let lastQr = null;

// ⚡ WHATSAPP CLIENT SETUP (Session save karne ke liye LocalAuth)
const client = new Client({
    authStrategy: new LocalAuth({ clientId: "breakapp-bot" }),
    puppeteer: {
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--disable-gpu',
            '--no-first-run',
            '--no-zygote',
            '--single-process'
        ]
    }
});

// ⚡ SAFE INITIALIZE (double-initialize crash se bachata hai)
function safeInitialize() {
    if (isInitializing) {
        console.log('⏳ Already initializing, skipping duplicate call...');
        return;
    }
    isInitializing = true;
    client.initialize().catch(err => {
        console.error('❌ Initialize failed:', err.message);
        isInitializing = false;
    });
}

// ⚡ QR CODE GENERATOR — terminal me bhi, aur /qr route ke liye store bhi
client.on('qr', (qr) => {
    lastQr = qr;
    isReady = false;
    console.log('\n==================================================');
    console.log('📱 New QR generated.');
    console.log('   Terminal me neeche dikh raha hai, YA browser me');
    console.log('   /qr route khol ke clean image se scan karo.');
    console.log('==================================================\n');
    qrcodeTerminal.generate(qr, { small: true });
});

// ⚡ READY LISTENER
client.on('ready', () => {
    isReady = true;
    isInitializing = false;
    lastQr = null;
    console.log('\n✅ BOOM! WHATSAPP GATEWAY IS READY & CONNECTED!');
    console.log('Listening for Firebase triggers...\n');
});

// ⚡ AUTO-RECONNECT ON DISCONNECT
client.on('disconnected', (reason) => {
    isReady = false;
    console.log('⚠️ WhatsApp disconnected:', reason);
    console.log('🔄 Reinitializing in 8 seconds...');
    setTimeout(() => {
        isInitializing = false;
        safeInitialize();
    }, 8000);
});

// ⚡ AUTH FAILURE HANDLER — session expire hone par fresh QR
client.on('auth_failure', (msg) => {
    isReady = false;
    isInitializing = false;
    console.error('❌ Auth failure:', msg);
    console.log('🔄 Reinitializing for fresh QR...');
    safeInitialize();
});

safeInitialize();

// ⚡ ANTI-BAN HUMAN DELAY FUNCTION (1 to 2.5 seconds)
const delay = ms => new Promise(res => setTimeout(res, ms));

// ============================================================================
// ⚡ QR CODE — BROWSER ME DEKHNE KE LIYE (Railway logs unreliable hote hain)
// ============================================================================
app.get('/qr', async (req, res) => {
    if (isReady) {
        return res.send('<h2 style="font-family:sans-serif">✅ WhatsApp already connected hai — QR ki zarurat nahi.</h2>');
    }
    if (!lastQr) {
        return res.send('<h2 style="font-family:sans-serif">⏳ QR abhi generate nahi hua. 5 second me page refresh karo.</h2>');
    }
    try {
        const qrImage = await QRCode.toDataURL(lastQr);
        res.send(`
            <html><body style="display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#111;">
                <div style="text-align:center;color:white;font-family:sans-serif;">
                    <h2>WhatsApp → Linked Devices → Link a Device se scan karo</h2>
                    <img src="${qrImage}" style="width:300px;height:300px;" />
                    <p>QR expire ho jaye to page refresh kar lena</p>
                </div>
            </body></html>
        `);
    } catch (err) {
        res.status(500).send('QR image banane me error: ' + err.message);
    }
});

// ⚡ HEALTH CHECK ENDPOINT
app.get('/health', (req, res) => {
    res.status(200).json({
        status: isReady ? 'CONNECTED' : 'DISCONNECTED',
        ready: isReady,
        timestamp: new Date().toISOString()
    });
});

// ============================================================================
// ⚡ FIREBASE WEBHOOK ENDPOINT
// ============================================================================
app.post('/send-message', async (req, res) => {
    const { token, phone, message } = req.body;

    // 1. Verify Security Token
    if (token !== SECRET_TOKEN) {
        console.log(`❌ Unauthorized connection attempt blocked.`);
        return res.status(403).json({ error: 'Unauthorized' });
    }

    // 2. Validate Data
    if (!phone || !message) {
        return res.status(400).json({ error: 'Missing phone or message' });
    }

    // 3. WhatsApp client ready hai ya nahi
    if (!isReady) {
        console.log(`⚠️ Request aayi but WhatsApp client ready nahi hai. Skipping ${phone}.`);
        return res.status(503).json({ error: 'WhatsApp client not connected yet' });
    }

    try {
        // WhatsApp API format: 919876543210@c.us
        const chatId = `${phone}@c.us`;

        // 4. Check karo number WhatsApp pe registered hai ya nahi
        const isRegistered = await client.isRegisteredUser(chatId);
        if (!isRegistered) {
            console.log(`⚠️ ${phone} WhatsApp pe registered nahi hai. Skipping.`);
            return res.status(400).json({ error: 'Number not on WhatsApp' });
        }
        console.log(`✅ ${phone} is on WhatsApp. Sending...`);

        // ⚡ ANTI-BAN: Artificial delay before typing/sending
        const waitTime = Math.floor(Math.random() * 1500) + 1000;
        await delay(waitTime);

        // 5. Timeout wrap — taaki sendMessage silently hang na ho
        await Promise.race([
            client.sendMessage(chatId, message),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('sendMessage timeout after 15s')), 15000)
            )
        ]);

        console.log(`🚀 Message successfully delivered to ${phone}`);
        res.status(200).json({ success: true });
    } catch (error) {
        console.error(`❌ Failed to send alert to ${phone}:`, error.message);
        res.status(500).json({ error: 'Failed to send message', details: error.message });
    }
});

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => {
    console.log(`⚙️  Internal Web Server running on port ${PORT}`);
});