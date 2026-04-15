# AI Interview Platform — Local Setup

## Why run locally?
Claude.ai embeds apps inside an iframe that **blocks camera/microphone** at the browser
security level — even if you allowed it in site settings. Running locally on your own
machine bypasses this completely.

---

## Setup (takes about 2 minutes)

### 1. Install Node.js
Download from https://nodejs.org (choose the LTS version) and install it.

### 2. Add your Gemini API key securely
Create a `.env` file in the project root (you can copy `.env.example`) and add:

```env
REACT_APP_GEMINI_API_KEY=your_gemini_api_key_here
```

Get your key from Google AI Studio and keep `.env` private.

### 3. Install dependencies
Open a terminal in this folder and run:

```bash
npm install
```

### 4. Start the app
```bash
npm start
```

Your browser will open automatically at **http://localhost:3000**

---

## First run
1. Upload your resume (PDF or TXT)
2. On the System Check screen, click **Allow Camera & Microphone**
3. Your browser will show a permission popup — click **Allow**
4. All three checks (Camera ✓, Microphone ✓, Internet ✓) will turn green
5. Click **Start Interview**

---

## Features
- ✅ PDF resume parsing
- ✅ Live camera feed + proctoring
- ✅ AI speaks questions aloud (Text-to-Speech)
- ✅ Voice answers with live transcript (Speech-to-Text)
- ✅ 15s thinking timer + 2:30 answer timer per question
- ✅ Head movement / attention detection
- ✅ Full performance report with scores, charts, and suggestions

---

## Troubleshooting

**Camera still blocked?**
- Make sure no other app (Zoom, Teams, etc.) is using your camera
- Check `chrome://settings/content/camera` and ensure localhost is allowed

**API errors?**
- Double-check `REACT_APP_GEMINI_API_KEY` in your `.env`
- Make sure your Gemini key is active and has quota

**npm not found?**
- Restart your terminal after installing Node.js
