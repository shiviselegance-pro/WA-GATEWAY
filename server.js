const express = require('express');
const cors = require('cors');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');

const app = express();
app.use(cors());
app.use(express.json());

// ⚡ SECURITY TOKEN
const SECRET_TOKEN = "ARES_SECRET_WA_KEY_2026";

// ⚡ CONNECTION STATE TRACKER
let isReady = false;
let isInitializing = false;

// ============================================================================
// ⚡ WHATSAPP CLIENT SETUP
// ============================================================================

const client = new Client({
    authStrategy: new LocalAuth({ clientId: "breakapp-bot" }),
    puppeteer: {
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-accelerated-2d-canvas',
            '--no-first-run',
            '--no-zygote',
            '--single-process',
            '--disable-gpu'
        ]
    }
});

// ============================================================================
// ⚡ CLIENT EVENT HANDLERS
// ============================================================================

client.on('qr', (qr) => {
    isReady = false;
    console.log('\n==================================================');
    console.log('📱 SCAN THIS QR CODE WITH YOUR WHATSAPP');
    console.log('   (Linked Devices → Link a Device)');
    console.log('==================================================\n');
    qrcode.generate(qr, { small: true });
    console.log('\n⏳ Waiting for scan...\n');
});

client.on('authenticated', () => {
    console.log('🔐 WhatsApp authenticated successfully! Session saved.');
});

client.on('auth_failure', (msg) => {
    isReady = false;
    isInitializing = false;
    console.error('\n❌ Auth failure — session expired:', msg);
    console.log('🔄 Clearing session and restarting in 5 seconds...\n');
    setTimeout(() => { safeInitialize(); }, 5000);
});

client.on('ready', () => {
    isReady = true;
    isInitializing = false;
    const info = client.info;
    console.log('\n✅ BOOM! WHATSAPP GATEWAY IS READY & CONNECTED!');
    console.log(`📱 Connected as: ${info?.pushname} (${info?.wid?.user})`);
    console.log('🔥 Listening for Firebase triggers...\n');
});

client.on('disconnected', (reason) => {
    isReady = false;
    isInitializing = false;
    console.warn('\n⚠️  WhatsApp disconnected! Reason:', reason);
    console.log('🔄 Attempting to reconnect in 8 seconds...\n');
    setTimeout(() => { safeInitialize(); }, 8000);
});

// ============================================================================
// ⚡ SAFE INITIALIZE
// ============================================================================

function safeInitialize() {
    if (isInitializing) {
        console.log('⏳ Already initializing, skipping duplicate call.');
        return;
    }
    isInitializing = true;
    console.log('🚀 Initializing WhatsApp client...');
    client.initialize().catch((err) => {
        isInitializing = false;
        console.error('❌ Initialization error:', err.message);
        console.log('🔄 Retrying in 10 seconds...');
        setTimeout(safeInitialize, 10000);
    });
}

safeInitialize();

// ============================================================================
// ⚡ ANTI-BAN DELAY
// ============================================================================

const delay = ms => new Promise(res => setTimeout(res, ms));

// ============================================================================
// ⚡ HEALTH CHECK
// ============================================================================

app.get('/health', (req, res) => {
    res.json({
        status: isReady ? 'CONNECTED' : 'DISCONNECTED',
        ready: isReady,
        timestamp: new Date().toISOString()
    });
});

// ============================================================================
// ⚡ CORE SEND FUNCTION (with registration check)
// ============================================================================

async function sendWAMessage(phone, message) {
    // Clean number — remove all non-digits
    const cleanPhone = phone.replace(/\D/g, '');

    // Add 91 if missing
    let finalPhone = cleanPhone;
    if (!finalPhone.startsWith('91') && finalPhone.length === 10) {
        finalPhone = '91' + finalPhone;
    }

    console.log(`📲 Processing number: ${phone} → cleaned: ${finalPhone}`);

    if (finalPhone.length < 11 || finalPhone.length > 13) {
        console.warn(`⚠️  Invalid phone length (${finalPhone.length} digits): ${finalPhone}`);
        return { ok: false, reason: 'invalid_number' };
    }

    const chatId = `${finalPhone}@c.us`;

    // Step 1: Check if number is on WhatsApp
    try {
        const isRegistered = await Promise.race([
            client.isRegisteredUser(chatId),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('isRegisteredUser timed out')), 10000)
            )
        ]);

        if (!isRegistered) {
            console.warn(`⚠️  ${finalPhone} is NOT registered on WhatsApp. Skipping.`);
            return { ok: false, reason: 'not_on_whatsapp' };
        }

        console.log(`✅ ${finalPhone} is on WhatsApp. Sending...`);
    } catch (checkErr) {
        console.warn(`⚠️  Could not verify ${finalPhone}:`, checkErr.message, '— attempting send anyway.');
    }

    // Step 2: Anti-ban delay
    const waitTime = Math.floor(Math.random() * 1500) + 1000;
    await delay(waitTime);

    // Step 3: Send with timeout
    try {
        await Promise.race([
            client.sendMessage(chatId, message),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('sendMessage timed out after 15s')), 15000)
            )
        ]);

        console.log(`✅ Message successfully delivered to ${finalPhone}`);
        return { ok: true };
    } catch (sendErr) {
        console.error(`❌ sendMessage failed for ${finalPhone}:`, sendErr.message);
        return { ok: false, reason: sendErr.message };
    }
}

// ============================================================================
// ⚡ FIREBASE WEBHOOK
// ============================================================================

app.post('/send-message', async (req, res) => {
    const { token, phone, message } = req.body;

    // 1. Security check
    if (token !== SECRET_TOKEN) {
        console.log('❌ Unauthorized attempt blocked.');
        return res.status(403).json({ error: 'Unauthorized' });
    }

    // 2. Validate payload
    if (!phone || !message) {
        return res.status(400).json({ error: 'Missing phone or message' });
    }

    // 3. WhatsApp ready check
    if (!isReady) {
        console.warn(`⚠️  Gateway not ready. Message to ${phone} dropped.`);
        return res.status(503).json({ error: 'WhatsApp gateway not ready.' });
    }

    const result = await sendWAMessage(phone, message);

    if (result.ok) {
        return res.status(200).json({ success: true });
    } else {
        return res.status(500).json({ error: result.reason });
    }
});

// ============================================================================
// ⚡ START SERVER
// ============================================================================

const PORT = 5001;
app.listen(PORT, () => {
    console.log(`\n⚙️  BreakApp WhatsApp Gateway running on port ${PORT}`);
    console.log(`🔗 Health check: http://localhost:${PORT}/health\n`);
});