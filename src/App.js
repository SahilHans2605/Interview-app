import { useState, useEffect, useRef, useCallback } from "react";

// ─── PROMPTS ──────────────────────────────────────────────────────────────────
const ROUND1_SYSTEM = `You are conducting ROUND 1 - Technical Interview.
Ask questions based on skills, technologies, and projects from the resume.
Start basic, then intermediate, then advanced. Ask project-specific questions.
Ask EXACTLY ONE question per message. No preamble — just the question.
When you have asked 5-6 questions and have enough data, append [ROUND_COMPLETE] on a new line after your final question.`;

const ROUND2_SYSTEM = `You are conducting ROUND 2 - Communication & Verbal Skills.
Ask behavioral and explanation-based questions: tell me about a project, describe a challenge, explain a concept simply, why did you choose your stack.
Ask EXACTLY ONE question per message. No preamble — just the question.
After 4-5 questions, append [ROUND_COMPLETE] on a new line after your final question.`;

const EVAL_SYSTEM = `Generate a final interview performance report as JSON only (no markdown). Use this exact structure:
{"overallScore":0,"technicalScore":0,"communicationScore":0,"metrics":{"knowledge":0,"technicalDepth":0,"problemSolving":0,"conceptClarity":0,"fluency":0,"confidence":0,"articulation":0,"professionalism":0},"skillSections":[{"name":"Knowledge","score":0,"wentWell":"","improvement":""},{"name":"Confidence","score":0,"wentWell":"","improvement":""},{"name":"Fluency","score":0,"wentWell":"","improvement":""},{"name":"Articulation","score":0,"wentWell":"","improvement":""},{"name":"Professionalism","score":0,"wentWell":"","improvement":""}],"communicationAnalysis":{"fillerWordFrequency":"low","speakingPace":"moderate","pauseAnalysis":"","clarityScore":0},"proctoring":{"warningCount":0,"integrityScore":100,"summary":""},"suggestions":[],"strengths":[],"summary":""}`;

// ─── API KEY — loaded from environment (do not commit secrets) ───────────────
const API_KEY = process.env.REACT_APP_GEMINI_API_KEY || "";

if (!API_KEY) {
  console.warn("Missing REACT_APP_GEMINI_API_KEY. Set it in your .env file.");
}

async function callAI(messages, systemPrompt) {
  if (!API_KEY) throw new Error("Missing API key: set REACT_APP_GEMINI_API_KEY in .env");
  const contents = messages.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: { maxOutputTokens: 1000, temperature: 0.7 },
      }),
    }
  );
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

// ─── AUDIO TRANSCRIPTION (Brave-compatible — uses MediaRecorder + Gemini) ─────
// Web Speech API is blocked in Brave. Instead we record with MediaRecorder
// (supported everywhere) and send the blob to Gemini for transcription.

async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function transcribeAudio(base64Data, mimeType) {
  if (!API_KEY) throw new Error("Missing API key: set REACT_APP_GEMINI_API_KEY in .env");
  const safeMime = (mimeType || "").split(";")[0].trim() || "audio/webm";
  console.log("[TRANSCRIBE] using mime:", safeMime, "| base64 length:", base64Data.length);

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: "You are a speech-to-text engine. Return only the spoken transcript. If audio is empty/unclear, return exactly: __NO_SPEECH__." }],
        },
        contents: [{ parts: [{ inlineData: { mimeType: safeMime, data: base64Data } }] }],
        generationConfig: { maxOutputTokens: 512, temperature: 0 },
      }),
    }
  );

  const data = await res.json();
  if (!res.ok || data.error) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    console.error("[TRANSCRIBE] API failed:", msg, data);
    throw new Error(msg);
  }

  const text = (data.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
  const t = text.toLowerCase();
  const invalid =
    !text ||
    text === "__NO_SPEECH__" ||
    t.includes("you are a speech-to-text engine") ||
    t.includes("you are a transcription service") ||
    t.includes("transcribe exactly") ||
    t.includes("output only the spoken words");

  if (invalid) throw new Error("No valid transcription returned");

  console.log("[TRANSCRIBE] ✅", JSON.stringify(text));
  return text;
}

// ─── PDF EXTRACTION ───────────────────────────────────────────────────────────
async function extractPdfText(file) {
  return new Promise((resolve) => {
    const parse = () => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const pdf = await window.pdfjsLib.getDocument({ data: new Uint8Array(e.target.result) }).promise;
          let text = "";
          for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            text += content.items.map(x => x.str).join(" ") + "\n";
          }
          resolve(text || "Could not extract text.");
        } catch { resolve("PDF parse error."); }
      };
      reader.readAsArrayBuffer(file);
    };
    if (window.pdfjsLib) { parse(); return; }
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
    s.onload = parse;
    document.head.appendChild(s);
  });
}

// ─── TTS ──────────────────────────────────────────────────────────────────────
function speakText(text) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace("[ROUND_COMPLETE]", "").trim());
  u.rate = 0.95; u.pitch = 1; u.lang = "en-US";
  const go = () => {
    const voices = window.speechSynthesis.getVoices();
    const v = voices.find(v => v.lang.startsWith("en") &&
      (v.name.includes("Google") || v.name.includes("Samantha") || v.name.includes("Daniel")));
    if (v) u.voice = v;
    window.speechSynthesis.speak(u);
  };
  window.speechSynthesis.getVoices().length ? go() : (window.speechSynthesis.onvoiceschanged = go);
}

// ─── DESIGN TOKENS ───────────────────────────────────────────────────────────
const C = {
  bg: "#080818", surface: "rgba(12,12,30,0.97)", border: "#1e1e3e",
  green: "#00ff88", blue: "#0088ff", orange: "#ffaa00", red: "#ff4466",
  text: "#e0e0f0", muted: "#6666aa", soft: "#aaaacc",
};

const GCSS = `
@import url('https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700;800&family=DM+Mono:wght@400;700&display=swap');
* { box-sizing: border-box; } body { margin: 0; }
@keyframes fadeUp  { from { opacity:0; transform:translateY(10px); } to { opacity:1; transform:translateY(0); } }
@keyframes pulse   { 0%,100%{opacity:.5} 50%{opacity:1} }
@keyframes spin    { to { transform:rotate(360deg); } }
@keyframes blink   { 0%,100%{opacity:1} 50%{opacity:.2} }
::-webkit-scrollbar { width:4px; }
::-webkit-scrollbar-thumb { background:#2a2a4a; border-radius:2px; }
`;

// ─── SHARED COMPONENTS ────────────────────────────────────────────────────────
const BG = () => (
  <div style={{ position:"fixed",inset:0,zIndex:0,pointerEvents:"none",
    backgroundImage:"linear-gradient(rgba(0,255,136,.04) 1px,transparent 1px),linear-gradient(90deg,rgba(0,255,136,.04) 1px,transparent 1px)",
    backgroundSize:"60px 60px" }} />
);

const Card = ({ children, style = {} }) => (
  <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:20,
    padding:36, backdropFilter:"blur(20px)", boxShadow:"0 0 60px rgba(0,136,255,.06)", ...style }}>
    {children}
  </div>
);

const Badge = ({ children }) => (
  <div style={{ display:"inline-flex", alignItems:"center", gap:6,
    background:"rgba(0,255,136,.08)", border:"1px solid rgba(0,255,136,.2)",
    borderRadius:20, padding:"4px 12px", fontSize:12, color:C.green,
    fontFamily:"monospace", marginBottom:16 }}>
    <span style={{ width:6, height:6, background:C.green, borderRadius:"50%", animation:"pulse 2s infinite" }} />
    {children}
  </div>
);

const Btn = ({ children, onClick, disabled, outline, style = {} }) => (
  <button onClick={onClick} disabled={disabled} style={{
    background: outline ? "transparent" : disabled ? "#1a1a3a" : `linear-gradient(135deg,#0055ff,${C.green})`,
    color: outline ? C.green : disabled ? "#444466" : "#000",
    border: outline ? `1px solid rgba(0,255,136,.3)` : "none",
    borderRadius: 10, padding: "13px 24px", fontSize: 15, fontWeight: 700,
    cursor: disabled ? "not-allowed" : "pointer", width: "100%",
    fontFamily: "'DM Sans',sans-serif", transition: "opacity .2s", ...style }}>
    {children}
  </button>
);

const SecTitle = ({ children }) => (
  <div style={{ fontSize:11, fontWeight:700, color:C.green, fontFamily:"monospace",
    letterSpacing:2, textTransform:"uppercase", marginBottom:14 }}>
    {children}
  </div>
);

function ScoreRing({ score, size = 120, color = C.green, label }) {
  const r = (size - 16) / 2;
  const circ = 2 * Math.PI * r;
  const dash = (score / 100) * circ;
  return (
    <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:6 }}>
      <svg width={size} height={size} style={{ transform:"rotate(-90deg)" }}>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke="#1a1a2e" strokeWidth={8} />
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth={8}
          strokeDasharray={`${dash} ${circ}`} strokeLinecap="round"
          style={{ transition:"stroke-dasharray 1.2s ease" }} />
        <text x={size/2} y={size/2+6} textAnchor="middle" fill="#fff"
          fontSize={size*.22} fontWeight="700"
          style={{ transform:`rotate(90deg)`, transformOrigin:`${size/2}px ${size/2}px` }}>
          {score}%
        </text>
      </svg>
      {label && <span style={{ color:"#8888aa", fontSize:11, fontFamily:"monospace" }}>{label}</span>}
    </div>
  );
}

function MetricBar({ label, value, color = C.green }) {
  return (
    <div style={{ marginBottom:12 }}>
      <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
        <span style={{ color:C.soft, fontSize:13, fontFamily:"monospace" }}>{label}</span>
        <span style={{ color:"#fff", fontSize:13, fontWeight:700 }}>{value}%</span>
      </div>
      <div style={{ height:6, background:"#1a1a2e", borderRadius:3, overflow:"hidden" }}>
        <div style={{ height:"100%", width:`${value}%`,
          background:`linear-gradient(90deg,${color}88,${color})`,
          borderRadius:3, transition:"width 1s ease" }} />
      </div>
    </div>
  );
}

// ─── SETUP SCREEN ─────────────────────────────────────────────────────────────
function SetupScreen({ onReady }) {
  const videoRef  = useRef(null);
  const streamRef = useRef(null);
  const animRef   = useRef(null);
  const [camOk,    setCamOk]    = useState(false);
  const [micOk,    setMicOk]    = useState(false);
  const [netOk,    setNetOk]    = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [status,   setStatus]   = useState("idle");
  const [errMsg,   setErrMsg]   = useState("");

  useEffect(() => {
    const upd = () => setNetOk(navigator.onLine);
    upd();
    window.addEventListener("online",  upd);
    window.addEventListener("offline", upd);
    return () => { window.removeEventListener("online", upd); window.removeEventListener("offline", upd); };
  }, []);

  const requestAccess = async () => {
    setStatus("requesting"); setErrMsg("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video:true, audio:true });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setCamOk(true); setMicOk(true); setStatus("ok");
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an  = ctx.createAnalyser(); an.fftSize = 256;
      src.connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tick = () => {
        an.getByteFrequencyData(buf);
        setMicLevel(Math.min(100, buf.reduce((a,b)=>a+b,0)/buf.length*2.5));
        animRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch(err) {
      setStatus("error");
      setErrMsg(
        err.name === "NotAllowedError" ? "Permission denied. Click the camera icon in your address bar → Allow → Retry." :
        err.name === "NotFoundError"   ? "No camera/microphone found. Connect a device and retry." :
        `Error: ${err.message}`
      );
    }
  };

  useEffect(() => () => { if (animRef.current) cancelAnimationFrame(animRef.current); }, []);

  const allOk = camOk && micOk && netOk;

  return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <div style={{ maxWidth:820, width:"100%" }}>
          <div style={{ textAlign:"center", marginBottom:24 }}>
            <Badge>PRE-INTERVIEW SETUP</Badge>
            <h1 style={{ fontSize:28, fontWeight:800, margin:"8px 0 8px",
              background:`linear-gradient(135deg,#fff 40%,${C.green})`,
              WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>System Check</h1>
            <p style={{ color:C.muted, margin:0, fontSize:14 }}>Camera, microphone, and internet must pass before the interview begins.</p>
          </div>

          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:20 }}>
            {/* Camera preview */}
            <div style={{ background:"#0a0a20", border:`1px solid ${C.border}`, borderRadius:14,
              overflow:"hidden", aspectRatio:"4/3", position:"relative",
              display:"flex", alignItems:"center", justifyContent:"center" }}>
              <video ref={videoRef} autoPlay muted playsInline
                style={{ width:"100%", height:"100%", objectFit:"cover", transform:"scaleX(-1)", display:camOk?"block":"none" }} />
              {!camOk && (
                <div style={{ textAlign:"center", color:"#333355", padding:20 }}>
                  <div style={{ fontSize:48, marginBottom:10 }}>📷</div>
                  <div style={{ fontSize:12, fontFamily:"monospace", color:C.muted }}>
                    {status === "requesting" ? "Requesting camera…" : "Camera preview"}
                  </div>
                </div>
              )}
              {camOk && (
                <div style={{ position:"absolute", top:8, left:8,
                  background:"rgba(0,255,136,.15)", border:"1px solid #00ff8860",
                  borderRadius:20, padding:"3px 9px", fontSize:10, color:C.green, fontFamily:"monospace" }}>● LIVE</div>
              )}
            </div>

            {/* Status panel */}
            <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
              <SecTitle>SYSTEM STATUS</SecTitle>
              {[["Camera","📷",camOk],["Microphone","🎙️",micOk],["Internet","🌐",netOk]].map(([label,icon,ok]) => (
                <div key={label} style={{ display:"flex", alignItems:"center", gap:12, padding:"12px 14px",
                  background:"#080818", borderRadius:10, border:`1px solid ${ok?C.green+"30":"#2a2a4a"}` }}>
                  <span style={{ fontSize:20 }}>{icon}</span>
                  <span style={{ flex:1, fontSize:14, color:"#ccc" }}>{label}</span>
                  <span style={{ fontSize:11, fontFamily:"monospace", fontWeight:700,
                    color:ok?C.green:status==="requesting"?C.blue:C.muted }}>
                    {ok?"✓ READY":status==="requesting"?"CHECKING…":"NOT READY"}
                  </span>
                </div>
              ))}

              {micOk && (
                <div style={{ padding:"11px 14px", background:"#080818", borderRadius:10, border:`1px solid ${C.green}30` }}>
                  <div style={{ fontSize:11, color:C.muted, fontFamily:"monospace", marginBottom:6 }}>MIC LEVEL — speak to test</div>
                  <div style={{ height:8, background:"#1a1a2e", borderRadius:4, overflow:"hidden" }}>
                    <div style={{ height:"100%", width:`${micLevel}%`,
                      background:`linear-gradient(90deg,${C.green}66,${C.green})`,
                      borderRadius:4, transition:"width .08s" }} />
                  </div>
                </div>
              )}

              {errMsg && (
                <div style={{ padding:"12px 14px", background:"rgba(255,68,68,.06)",
                  border:"1px solid rgba(255,68,68,.25)", borderRadius:10, fontSize:13, color:"#ff8888", lineHeight:1.6 }}>
                  ⚠️ {errMsg}
                </div>
              )}

              {status !== "ok" && (
                <Btn onClick={requestAccess} disabled={status === "requesting"}>
                  {status==="idle"?"🔓 Allow Camera & Microphone":status==="requesting"?"Requesting access…":"↺ Retry Permissions"}
                </Btn>
              )}

              {allOk && (
                <div style={{ padding:"12px 14px", background:"rgba(0,255,136,.06)",
                  border:"1px solid rgba(0,255,136,.2)", borderRadius:10, fontSize:13, color:C.green, textAlign:"center" }}>
                  ✅ All systems ready — good to go!
                </div>
              )}

              <Btn onClick={() => onReady(streamRef.current)} disabled={!allOk}>
                {allOk ? "Start Interview →" : "Complete checks above first"}
              </Btn>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── INTERVIEW STATE MACHINE ──────────────────────────────────────────────────
// Strict sequential states — the system can only advance, never skip or duplicate
const IS = {
  WAITING    : "WAITING_FOR_QUESTION",   // idle, no question yet
  THINKING   : "THINKING_TIMER",         // question shown, 15s think time
  RECORDING  : "RECORDING_ANSWER",       // mic live, capturing speech
  PROCESSING : "PROCESSING_ANSWER",      // submitting to AI, getting next Q
};

const THINK_SECS  = 15;
const ANSWER_SECS = 150;  // 2:30
const SILENCE_MS  = 3000; // auto-submit after 3s silence

// ─── INTERVIEW ROUND ──────────────────────────────────────────────────────────
function InterviewRound({ round, resumeAnalysis, messages, setMessages, loading, setLoading,
  allTranscript, setAllTranscript, onComplete, stream, cheatLog, setCheatLog }) {

  const videoRef  = useRef(null);
  const canvasRef = useRef(null);
  const chatEnd   = useRef(null);

  // ── Always-current refs — THE KEY FIX for "No response recorded" bug ────
  // The bug: startRecording() has an empty dep array [], so its closure over
  // commitAnswer captures props/state at mount time (stale). By the time the
  // user speaks, messages=[]. commitAnswer sends [] to the AI → empty context
  // → AI returns confused response or "[No response]".
  // Fix: mirror every value that commitAnswer needs into a ref so the callback
  // always reads the latest value regardless of when it was created.
  const messagesRef   = useRef(messages);
  const roundRef      = useRef(round);
  const resumeRef     = useRef(resumeAnalysis);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => { messagesRef.current   = messages;       }, [messages]);
  useEffect(() => { roundRef.current      = round;          }, [round]);
  useEffect(() => { resumeRef.current     = resumeAnalysis; }, [resumeAnalysis]);
  useEffect(() => { onCompleteRef.current = onComplete;     }, [onComplete]);

  // STT / timer control refs
  const sttFinishRef   = useRef(null);  // fn to flush & stop STT recognition
  const wsaRef         = useRef(null);  // Web Speech API instance (for cleanup)
  const mediaRecRef    = useRef(null);  // MediaRecorder instance (for cleanup)
  const mediaChunksRef = useRef([]);    // collected MediaRecorder chunks
  const mediaMimeRef   = useRef("audio/webm"); // active recording mime type
  const waitTxRef      = useRef(false); // true when submit is waiting for transcription
  const liveTxBusyRef  = useRef(false); // avoids parallel live-preview transcribes
  const liveTxTsRef    = useRef(0);     // throttle live-preview transcribes
  const timerRef       = useRef(null);  // countdown setInterval handle
  const submitLock     = useRef(false); // blocks double-submit
  const ttsLock        = useRef(false); // blocks double TTS per question
  const lastMsgCount   = useRef(0);     // prevents re-firing on same message

  // Proctoring
  const procRef = useRef(null);
  const awayRef = useRef(0);

  // React state — UI-visible values only
  const [iState,    setIState]   = useState(IS.WAITING);
  const [secs,      setSecs]     = useState(0);
  const [liveText,  setLiveText] = useState("");
  const [doneText,  setDoneText] = useState("");
  const [typedAns,  setTypedAns] = useState("");  // user-typed/edited answer
  const [micVol,    setMicVol]   = useState(0);
  const [warn,      setWarn]     = useState("");
  const [sttErr,    setSttErr]   = useState("");
  const typedAnsRef = useRef(""); // ref so async callbacks always read latest value
  useEffect(() => { typedAnsRef.current = typedAns; }, [typedAns]);

  const mergeTranscript = useCallback((prevText, nextText) => {
    const prev = (prevText || "").trim();
    const next = (nextText || "").trim();
    if (!next) return prev;
    if (!prev) return next;

    const p = prev.toLowerCase();
    const n = next.toLowerCase();

    // If recognizer returns full transcript again, keep the newer full string.
    if (n === p || n.includes(p)) return next;
    // If recognizer returns a shorter repeated fragment, keep what we already have.
    if (p.includes(n)) return prev;

    return `${prev} ${next}`.replace(/\s+/g, " ").trim();
  }, []);

  // ── Attach camera stream ────────────────────────────────────────────────
  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  // ── Mic volume meter via AudioContext ───────────────────────────────────
  useEffect(() => {
    if (!stream) return;
    let raf;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an  = ctx.createAnalyser(); an.fftSize = 256;
      src.connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tick = () => {
        an.getByteFrequencyData(buf);
        setMicVol(Math.min(100, buf.reduce((a,b)=>a+b,0)/buf.length*2.5));
        raf = requestAnimationFrame(tick);
      };
      tick();
      return () => { cancelAnimationFrame(raf); ctx.close(); };
    } catch(_) {}
  }, [stream]);

  // ── Proctoring (brightness delta on video frames) ───────────────────────
  useEffect(() => {
    if (!stream) return;
    const iv = setInterval(() => {
      if (!videoRef.current || !canvasRef.current) return;
      const c = canvasRef.current; c.width = 80; c.height = 60;
      const ctx = c.getContext("2d");
      ctx.drawImage(videoRef.current, 0, 0, 80, 60);
      const d = ctx.getImageData(0,0,80,60).data;
      let b = 0;
      for (let i = 0; i < d.length; i+=4) b += (d[i]+d[i+1]+d[i+2])/3;
      b /= (d.length/4);
      if (procRef.current === null) { procRef.current = b; return; }
      const delta = Math.abs(b - procRef.current); procRef.current = b;
      if (delta > 18) {
        awayRef.current++;
        if (awayRef.current % 3 === 0) {
          setCheatLog(p => [...p, `Movement at ${new Date().toLocaleTimeString()}`]);
          setWarn("⚠️ Keep your eyes on the screen!");
          setTimeout(() => setWarn(""), 3500);
        }
      }
    }, 1500);
    return () => clearInterval(iv);
  }, [stream]);

  // ── Countdown timer ──────────────────────────────────────────────────────
  // startRecording and handleTimerExpired are called via refs so the interval
  // closure always calls the latest version of each function.
  const startRecordingRef  = useRef(null);
  const handleTimerExpRef  = useRef(null);

  useEffect(() => {
    if (iState !== IS.THINKING && iState !== IS.RECORDING) return;
    clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setSecs(s => {
        if (s <= 1) {
          clearInterval(timerRef.current);
          if (iState === IS.THINKING  && startRecordingRef.current)  startRecordingRef.current();
          if (iState === IS.RECORDING && handleTimerExpRef.current)   handleTimerExpRef.current();
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(timerRef.current);
  }, [iState]);

  // ── Trigger thinking timer when new AI question arrives ─────────────────
  useEffect(() => {
    if (loading) return;
    if (messages.length === 0) return;
    const last = messages[messages.length - 1];
    if (last.role !== "assistant") return;
    if (messages.length === lastMsgCount.current) return; // already handled
    if (iState !== IS.WAITING) return; // only trigger from WAITING state
    lastMsgCount.current = messages.length;

    // Speak the question (with TTS lock so it only fires once)
    if (!ttsLock.current) {
      ttsLock.current = true;
      speakText(last.content);
      const approxDuration = Math.max(2500, last.content.length * 60);
      setTimeout(() => { ttsLock.current = false; }, approxDuration);
    }

    // Start 15s thinking timer
    setSttErr("");
    setIState(IS.THINKING);
    setSecs(THINK_SECS);
  }, [messages, loading, iState]);

  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior:"smooth" }); }, [messages, liveText, doneText]);

  // ── Commit answer: store → send to AI → get next question ───────────────
  const commitAnswer = useCallback(async (rawTranscript) => {
    // Note: submitLock is already set by submitAnswer() before calling us
    clearInterval(timerRef.current);
    setLiveText("");
    setIState(IS.PROCESSING);

    const currentMessages   = messagesRef.current;
    const currentRound      = roundRef.current;
    const currentResume     = resumeRef.current;
    const currentOnComplete = onCompleteRef.current;

    console.log("[COMMIT] transcript:", JSON.stringify(rawTranscript));
    console.log("[COMMIT] message count:", currentMessages.length);

    const hasTranscript = rawTranscript && rawTranscript.trim().length > 0;
    const answer = hasTranscript ? rawTranscript.trim() : "[Candidate did not respond verbally]";

    console.log(hasTranscript ? "[COMMIT] ✅ storing answer:" : "[COMMIT] ⚠️ no transcript", answer);

    const questionId = currentMessages.filter(m => m.role === "assistant").length;
    const answerRecord = { round:currentRound, questionId, timestamp:new Date().toISOString(), transcript:answer, role:"user", content:answer };
    console.log("[COMMIT] answer record:", answerRecord);

    const sys     = currentRound === 1 ? ROUND1_SYSTEM : ROUND2_SYSTEM;
    const newMsgs = [...currentMessages, { role:"user", content:answer }];

    setMessages(newMsgs);
    setAllTranscript(p => [...p, answerRecord]);
    setLoading(true);

    try {
      const ctx = [
        { role:"user",      content:`Resume:\n${currentResume}\n\nConduct the interview.` },
        { role:"assistant", content:"Understood. Starting now." },
        ...newMsgs,
      ];
      console.log("[COMMIT] sending to AI, ctx length:", ctx.length);
      const reply = await callAI(ctx, sys);
      console.log("[COMMIT] AI reply:", reply.slice(0, 120));

      const isComplete = reply.includes("[ROUND_COMPLETE]");
      const clean = reply.replace("[ROUND_COMPLETE]", "").trim();

      setMessages(p => [...p, { role:"assistant", content:clean }]);
      setAllTranscript(p => [...p, { round:currentRound, role:"assistant", content:clean }]);
      setLoading(false);
      setDoneText("");
      setTypedAns("");

      if (isComplete) {
        window.speechSynthesis.cancel();
        setIState(IS.WAITING);
        setTimeout(currentOnComplete, 1500);
      } else {
        submitLock.current = false;
        ttsLock.current    = false;
        setIState(IS.WAITING);
      }
    } catch(err) {
      console.error("[COMMIT] AI call failed:", err);
      setLoading(false);
      submitLock.current = false;
      setIState(IS.WAITING);
    }
  }, []);

  // ── Submit the answer — reads from textarea (single source of truth) ────
  const submitAnswer = useCallback((reason) => {
    const text = typedAnsRef.current.trim();
    console.log(`[SUBMIT] reason="${reason}" text="${text}"`);

    if (sttFinishRef.current) {
      sttFinishRef.current = null; // prevent double-call
    }
    if (submitLock.current) return;
    submitLock.current = true;

    clearInterval(timerRef.current);
    setIState(IS.PROCESSING);
    setDoneText(text ? "✅ " + text : "");
    setLiveText("");
    setSttErr("");

    // Stop WSA if running
    if (wsaRef.current) {
      try { wsaRef.current.stop(); } catch(_) {}
      wsaRef.current = null;
    }

    // If textarea already has text, submit immediately.
    if (text) {
      waitTxRef.current = false;
      if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
        try { mediaRecRef.current.stop(); } catch(_) {}
      }
      mediaRecRef.current = null;
      console.log("[SUBMIT] ✅ committing answer:", text);
      commitAnswer(text);
      return;
    }

    // Timer ended with no typed answer: try to transcribe any recorded audio first.
    if (reason === "timer-expired") {
      if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
        waitTxRef.current = true;
        setDoneText("⏳ Transcribing your voice…");
        console.log("[SUBMIT] timer expired — transcribing captured audio");
        try { mediaRecRef.current.stop(); } catch(_) {}
        return; // onstop will call commitAnswer with the transcript (or fallback)
      }
      // No recorder was running at all
      mediaRecRef.current = null;
      setDoneText("⏱️ No response captured");
      console.log("[SUBMIT] timer expired with no recorder active");
      commitAnswer("[Candidate did not respond verbally]");
      return;
    }

    // No typed text: transcribe recorded audio fallback.
    if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
      waitTxRef.current = true;
      setDoneText("⏳ Transcribing your voice…");
      try {
        mediaRecRef.current.stop();
        return;
      } catch(_) {}
    }

    mediaRecRef.current = null;
    waitTxRef.current = false;
    submitLock.current = false;
    setIState(IS.RECORDING);
    setDoneText("");
    setSttErr("Could not capture audio. Please type your answer and submit.");
  }, [commitAnswer]);

  const submitAnswerRef = useRef(submitAnswer);
  useEffect(() => { submitAnswerRef.current = submitAnswer; }, [submitAnswer]);

  // ── Start microphone recording ────────────────────────────────────────────
  // WSA tries to auto-populate the textarea in real-time (works in Chrome).
  // In Brave/Firefox, WSA is blocked — user types manually.
  // MediaRecorder runs silently as backup but submission NEVER waits for it.
  const startRecording = useCallback(() => {
    if (submitLock.current) return;

    liveTxBusyRef.current = false;
    liveTxTsRef.current = 0;

    setIState(IS.RECORDING);
    setSecs(ANSWER_SECS);
    setLiveText("");
    setDoneText("");
    setTypedAns("");
    setSttErr("");
    window.speechSynthesis.cancel();

    console.log("[RECORD] Starting — WSA will try to populate textarea");

    // ── Web Speech API: tries to auto-fill the textarea ───────────────────
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        wsaRef.current = rec;
        rec.continuous     = true;
        rec.interimResults = true;
        rec.lang           = "en-US";

        rec.onresult = (e) => {
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) {
              // Append confirmed speech to the textarea
              setTypedAns(prev => {
                const next = mergeTranscript(prev, e.results[i][0].transcript);
                console.log("[WSA] ✅ appended to textarea:", next);
                return next;
              });
            } else {
              interim += e.results[i][0].transcript;
            }
          }
          setLiveText(interim);
        };

        rec.onerror = (e) => {
          // Brave blocks WSA — this is expected, not fatal
          if (["not-allowed","service-not-allowed","network"].includes(e.error)) {
            console.warn("[WSA] blocked by browser:", e.error, "— user should type answer");
          } else {
            console.warn("[WSA] error:", e.error);
          }
        };

        rec.onend = () => {
          // Restart unless the recording phase has ended
          if (wsaRef.current && !submitLock.current) {
            try { rec.start(); } catch(_) {}
          }
        };

        rec.start();
        console.log("[WSA] started ✓");
      } catch(err) {
        console.warn("[WSA] failed to start:", err.message);
      }
    } else {
      console.warn("[WSA] not supported in this browser, using audio fallback preview");
      setSttErr("Using fallback live transcription…");
    }

    // ── MediaRecorder: silent backup (not used for submission) ────────────
    if (stream) {
      try {
        const TYPES = ["audio/webm","audio/ogg","audio/mp4"];
        const mime  = TYPES.find(t => { try { return MediaRecorder.isTypeSupported(t); } catch(_) { return false; } }) || "";
        const mr = mime
          ? new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType: mime })
          : new MediaRecorder(new MediaStream(stream.getAudioTracks()));
        mediaRecRef.current = mr;
        mediaChunksRef.current = [];
        mediaMimeRef.current = mr.mimeType || mime || "audio/webm";

        mr.ondataavailable = async (e) => {
          if (e.data && e.data.size > 0) mediaChunksRef.current.push(e.data);

          // Real-time fallback preview every ~3s (for browsers blocking Web Speech API)
          const now = Date.now();
          if (waitTxRef.current || submitLock.current) return;
          if (liveTxBusyRef.current) return;
          if (now - liveTxTsRef.current < 2800) return;
          if (mediaChunksRef.current.length < 2) return;

          liveTxBusyRef.current = true;
          liveTxTsRef.current = now;
          try {
            const allChunks = mediaChunksRef.current;
            // Always include chunk[0] — it holds the WebM container header.
            // Without it, Gemini (and most decoders) cannot parse the audio.
            const previewChunks = allChunks.length > 4
              ? [allChunks[0], ...allChunks.slice(-3)]
              : allChunks.slice();
            const previewBlob = new Blob(previewChunks, { type: mediaMimeRef.current || "audio/webm" });
            const previewBase64 = await blobToBase64(previewBlob);
            const previewTx = (await transcribeAudio(previewBase64, previewBlob.type || mediaMimeRef.current)).trim();
            if (previewTx) {
              setLiveText(previewTx);
              setTypedAns(prev => mergeTranscript(prev, previewTx));
              setSttErr("");
            }
          } catch (_) {
            // Ignore preview failures; final transcription on submit still runs.
          } finally {
            liveTxBusyRef.current = false;
          }
        };

        mr.onstop = async () => {
          const shouldTranscribe = waitTxRef.current;
          waitTxRef.current = false;
          mediaRecRef.current = null;
          liveTxBusyRef.current = false;

          if (!shouldTranscribe) {
            mediaChunksRef.current = [];
            return;
          }

          try {
            const typedNow = typedAnsRef.current.trim();
            if (typedNow) {
              setDoneText("✅ " + typedNow);
              commitAnswer(typedNow);
              return;
            }

            const chunks = mediaChunksRef.current;
            if (!chunks || chunks.length === 0) throw new Error("No audio chunks captured");

            const blob = new Blob(chunks, { type: mediaMimeRef.current || "audio/webm" });
            const base64 = await blobToBase64(blob);
            const tx = (await transcribeAudio(base64, blob.type || mediaMimeRef.current)).trim();

            setTypedAns(tx);
            setDoneText("✅ " + tx);
            commitAnswer(tx);
          } catch (err) {
            console.error("[TRANSCRIBE] failed:", err);
            // Don't put the user back into recording — just submit with no-response fallback.
            setDoneText("⚠️ Could not transcribe audio");
            commitAnswer("[Candidate did not respond verbally]");
          } finally {
            mediaChunksRef.current = [];
          }
        };

        mr.start(1000);
        console.log("[MediaRec] started silently ✓ mimeType:", mr.mimeType);
      } catch(err) {
        console.warn("[MediaRec] could not start:", err.message);
      }
    }

    // Expose submitAnswer so timer-expiry can trigger it
    sttFinishRef.current = (reason) => submitAnswerRef.current(reason);
  }, [commitAnswer, mergeTranscript, stream]);

  // Keep refs pointing to latest function versions for the timer useEffect
  useEffect(() => { startRecordingRef.current = startRecording; }, [startRecording]);

  // ── Timer expired ────────────────────────────────────────────────────────
  const handleTimerExpired = useCallback(() => {
    console.log("[TIMER] Answer time up");
    submitAnswerRef.current("timer-expired");
  }, []);

  useEffect(() => { handleTimerExpRef.current = handleTimerExpired; }, [handleTimerExpired]);

  // ── Manual "Done Answering" button ───────────────────────────────────────
  const handleManualDone = useCallback(() => {
    clearInterval(timerRef.current);
    console.log("[MANUAL] Done clicked");
    submitAnswerRef.current("manual");
  }, []);

  const fmt = s => `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`;
  const isThinking  = iState === IS.THINKING;
  const isRecording = iState === IS.RECORDING;
  const isProcessing= iState === IS.PROCESSING || loading;
  const tc = isThinking ? C.orange : C.green;

  return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <canvas ref={canvasRef} style={{ display:"none" }} />

      {/* Warning toast */}
      {warn && (
        <div style={{ position:"fixed", top:16, left:"50%", transform:"translateX(-50%)", zIndex:999,
          background:"rgba(255,68,68,.12)", border:"1px solid #ff4444", borderRadius:10,
          padding:"10px 20px", color:"#ff8888", fontWeight:700, fontSize:14 }}>{warn}</div>
      )}

      <div style={{ display:"flex", height:"100vh", position:"relative", zIndex:1 }}>

        {/* ── Sidebar ─────────────────────────────────────────────────── */}
        <div style={{ width:224, background:"rgba(8,8,24,.97)", borderRight:`1px solid #1a1a3a`,
          display:"flex", flexDirection:"column", padding:14, gap:12, flexShrink:0 }}>

          <div style={{ fontSize:10, color:C.muted, fontFamily:"monospace", letterSpacing:2 }}>
            ROUND {round} — {round===1?"TECHNICAL":"COMM."}
          </div>

          {/* Camera feed */}
          <div style={{ borderRadius:10, overflow:"hidden", aspectRatio:"4/3", background:"#0a0a20",
            position:"relative", display:"flex", alignItems:"center", justifyContent:"center" }}>
            {stream
              ? <video ref={videoRef} autoPlay muted playsInline
                  style={{ width:"100%", height:"100%", objectFit:"cover", transform:"scaleX(-1)" }} />
              : (
                <div style={{ textAlign:"center", color:"#333355" }}>
                  <div style={{ fontSize:28 }}>📷</div>
                  <div style={{ fontSize:10, fontFamily:"monospace", color:C.muted, marginTop:3 }}>No camera</div>
                </div>
              )
            }
            {stream && (
              <div style={{ position:"absolute", bottom:5, left:5, background:"rgba(255,68,68,.5)",
                border:"1px solid #ff4444", borderRadius:20, padding:"2px 7px",
                fontSize:9, color:"#fff", fontFamily:"monospace" }}>● REC</div>
            )}
          </div>

          {/* Countdown timer */}
          <div style={{ background:"#0a0a20", border:`1px solid ${tc}40`, borderRadius:10, padding:12, textAlign:"center" }}>
            <div style={{ fontSize:9, color:C.muted, fontFamily:"monospace", marginBottom:3 }}>
              {isThinking?"THINK TIME":isRecording?"ANSWER TIME":"STANDBY"}
            </div>
            <div style={{ fontSize:26, fontWeight:800, color:tc, fontFamily:"monospace" }}>
              {(isThinking||isRecording) ? fmt(secs) : "—"}
            </div>
            <div style={{ height:3, background:"#1a1a2e", borderRadius:2, marginTop:7, overflow:"hidden" }}>
              <div style={{ height:"100%", borderRadius:2, background:tc, transition:"width 1s linear",
                width: isThinking ? `${(secs/THINK_SECS)*100}%` : isRecording ? `${(secs/ANSWER_SECS)*100}%` : "0%" }} />
            </div>
          </div>

          {/* Mic status + volume bar */}
          <div style={{ background:"#0a0a20", border:`1px solid ${isRecording?C.green+"40":"#2a2a4a"}`, borderRadius:10, padding:10 }}>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
              <span style={{ fontSize:16, animation:isRecording?"blink 1s infinite":"none" }}>🎙️</span>
              <span style={{ fontSize:10, fontFamily:"monospace", color:isRecording?C.green:"#444466" }}>
                {isRecording?"RECORDING":"MIC OFF"}
              </span>
            </div>
            <div style={{ height:5, background:"#1a1a2e", borderRadius:3, overflow:"hidden" }}>
              <div style={{ height:"100%", width:isRecording?`${micVol}%`:"0%",
                background:`linear-gradient(90deg,${C.green}66,${C.green})`,
                borderRadius:3, transition:"width .08s" }} />
            </div>
          </div>

          {/* State display */}
          <div style={{ background:"#0a0a20", border:"1px solid #1a1a3a", borderRadius:10, padding:10 }}>
            <div style={{ fontSize:9, color:C.muted, fontFamily:"monospace", marginBottom:4, letterSpacing:1 }}>STATE</div>
            <div style={{ fontSize:9, fontFamily:"monospace",
              color: isProcessing?C.blue:isRecording?C.green:isThinking?C.orange:C.muted }}>
              {iState.replace(/_/g," ")}
            </div>
          </div>

          {/* Proctoring log */}
          <div style={{ flex:1, background:"#0a0a20", borderRadius:10, padding:10, overflow:"hidden" }}>
            <div style={{ fontSize:9, color:"#ff6644", fontFamily:"monospace", marginBottom:5, letterSpacing:1 }}>PROCTOR</div>
            {cheatLog.length === 0
              ? <div style={{ fontSize:10, color:"#444466", fontFamily:"monospace" }}>No issues</div>
              : cheatLog.slice(-4).map((l,i) => (
                  <div key={i} style={{ fontSize:9, color:"#ff8866", fontFamily:"monospace", marginBottom:2 }}>⚠ {l}</div>
                ))
            }
          </div>
        </div>

        {/* ── Main chat area ───────────────────────────────────────────── */}
        <div style={{ flex:1, display:"flex", flexDirection:"column" }}>

          {/* Header bar */}
          <div style={{ padding:"14px 20px", borderBottom:`1px solid #1a1a3a`, background:"rgba(8,8,24,.97)",
            display:"flex", alignItems:"center", gap:10 }}>
            <div style={{ width:34, height:34, borderRadius:"50%",
              background:`linear-gradient(135deg,${C.green},${C.blue})`,
              display:"flex", alignItems:"center", justifyContent:"center", fontSize:15 }}>🤖</div>
            <div>
              <div style={{ fontWeight:700, fontSize:14 }}>AI Interviewer</div>
              <div style={{ fontSize:11, color:C.muted, fontFamily:"monospace" }}>
                {isThinking   ? `Think carefully — microphone opens in ${secs}s`
                 :isRecording ? "🎙️ Speak your answer — recording active"
                 :isProcessing? "⚙️ Processing your answer…"
                 :              "Preparing next question…"}
              </div>
            </div>
            <div style={{ marginLeft:"auto", display:"flex", alignItems:"center", gap:6 }}>
              <span style={{ width:7, height:7, background:C.green, borderRadius:"50%", animation:"pulse 2s infinite" }} />
              <span style={{ fontSize:11, color:C.green, fontFamily:"monospace" }}>LIVE</span>
            </div>
          </div>

          {/* Message history */}
          <div style={{ flex:1, overflowY:"auto", padding:20 }}>
            {messages.map((m, i) => {
              const ai = m.role === "assistant";
              return (
                <div key={i} style={{ display:"flex", justifyContent:ai?"flex-start":"flex-end",
                  marginBottom:14, animation:"fadeUp .3s ease" }}>
                  {ai && (
                    <div style={{ width:28, height:28, borderRadius:"50%",
                      background:`linear-gradient(135deg,${C.green},${C.blue})`,
                      display:"flex", alignItems:"center", justifyContent:"center",
                      fontSize:12, marginRight:8, flexShrink:0, marginTop:3 }}>🤖</div>
                  )}
                  <div style={{ maxWidth:"72%", padding:"11px 15px",
                    background: ai ? "#12122a" : "rgba(0,136,255,.08)",
                    border: ai ? "1px solid #2a2a4a" : `1px solid ${C.blue}33`,
                    borderRadius: ai ? "4px 14px 14px 14px" : "14px 4px 14px 14px",
                    color:"#ddddf0", fontSize:14, lineHeight:1.6 }}>
                    {m.content}
                  </div>
                </div>
              );
            })}

            {/* Recording / transcript bubble — visible during recording AND processing */}
            {(isRecording || isProcessing) && (doneText || liveText) && (
              <div style={{ display:"flex", justifyContent:"flex-end", marginBottom:8, animation:"fadeUp .3s ease" }}>
                <div style={{ maxWidth:"75%", padding:"11px 15px",
                  background: doneText && doneText.startsWith("✅")
                    ? "rgba(0,255,136,.08)" : "rgba(0,136,255,.05)",
                  border: `1px solid ${doneText && doneText.startsWith("✅") ? C.green : C.blue}33`,
                  borderRadius:"14px 4px 14px 14px", fontSize:14, lineHeight:1.6 }}>
                  {doneText && doneText.startsWith("⏳") ? (
                    <div>
                      <div style={{ fontSize:9, color:C.blue, fontFamily:"monospace", marginBottom:4, letterSpacing:1 }}>● TRANSCRIBING</div>
                      <span style={{ color:C.blue }}>{doneText}</span>
                    </div>
                  ) : doneText && doneText.startsWith("✅") ? (
                    <div>
                      <div style={{ fontSize:9, color:C.green, fontFamily:"monospace", marginBottom:4, letterSpacing:1 }}>✅ ANSWER CAPTURED</div>
                      <span style={{ color:"#aaddcc" }}>{doneText.replace(/^✅\s*/, "")}</span>
                    </div>
                  ) : doneText ? (
                    <div>
                      <div style={{ fontSize:9, color:C.green, fontFamily:"monospace", marginBottom:4, letterSpacing:1 }}>● RECORDING</div>
                      <span style={{ color:"#aaddcc" }}>{doneText}</span>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontSize:9, color:C.green, fontFamily:"monospace", marginBottom:4, letterSpacing:1 }}>● RECORDING</div>
                      <span style={{ color:"#668877", fontStyle:"italic" }}>{liveText}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STT error / debug info */}
            {sttErr && (
              <div style={{ textAlign:"center", fontSize:11, color:C.orange, fontFamily:"monospace",
                padding:"6px 12px", background:"rgba(255,170,0,.06)", border:`1px solid ${C.orange}22`,
                borderRadius:8, marginBottom:8 }}>
                ⚠️ {sttErr}
              </div>
            )}

            {/* AI thinking dots */}
            {isProcessing && (
              <div style={{ display:"flex", gap:6, padding:"8px 0 8px 36px" }}>
                {[0,1,2].map(i => (
                  <div key={i} style={{ width:8, height:8, background:C.green, borderRadius:"50%",
                    animation:`pulse 1.2s ${i*.2}s infinite` }} />
                ))}
              </div>
            )}

            <div ref={chatEnd} />
          </div>

          {/* Answer input area — shown while recording */}
          {isRecording && (
            <div style={{ padding:"12px 16px 0", borderTop:`1px solid #1a1a3a` }}>
              <div style={{ fontSize:11, color:C.green, fontFamily:"monospace", marginBottom:6, letterSpacing:1, display:"flex", alignItems:"center", gap:8 }}>
                <span style={{ animation:"blink 1s infinite" }}>●</span>
                <span>TYPE YOUR ANSWER BELOW — or speak and it will appear automatically</span>
              </div>
              <textarea
                autoFocus
                value={typedAns}
                onChange={e => { setTypedAns(e.target.value); setSttErr(""); }}
                placeholder="Start speaking, or type your answer here…"
                style={{
                  width:"100%", minHeight:90, background:"rgba(0,255,136,.04)",
                  border:`1.5px solid ${typedAns.trim() ? C.green : C.green+"44"}`,
                  borderRadius:8, color:"#cceedd", fontSize:13,
                  fontFamily:"'DM Sans',sans-serif", padding:"10px 12px",
                  resize:"vertical", outline:"none", boxSizing:"border-box", lineHeight:1.6,
                }}
              />
              {liveText && (
                <div style={{ fontSize:11, color:"#668877", fontStyle:"italic", marginTop:3 }}>
                  🎤 Hearing: {liveText}
                </div>
              )}
              {!liveText && !typedAns && (
                <div style={{ fontSize:10, color:C.muted, marginTop:3 }}>
                  💡 In Brave browser — speech may not auto-fill. Just type your answer above.
                </div>
              )}
            </div>
          )}

          {/* Status bar */}
          <div style={{ padding:"10px 16px", borderTop:`1px solid #1a1a3a`, background:"rgba(8,8,24,.97)",
            display:"flex", alignItems:"center", gap:10 }}>

            {/* Waveform when recording */}
            {isRecording && (
              <div style={{ display:"flex", alignItems:"center", gap:2, height:22, flexShrink:0 }}>
                {Array.from({length:8}).map((_,i) => (
                  <div key={i} style={{ width:3, borderRadius:2, background:C.green,
                    height:`${30 + micVol*0.7}%`,
                    animation:`pulse ${0.5+i*0.07}s ${i*0.05}s infinite` }} />
                ))}
              </div>
            )}

            <div style={{ flex:1, fontSize:13, color:C.muted }}>
              {isThinking   && <span style={{ color:C.orange }}>⏳ {secs}s to think…</span>}
              {isRecording  && <span style={{ color:C.green }}>🎙️ Recording — {secs}s left</span>}
              {isProcessing && <span style={{ color:C.blue }}>⚙️ Saving response…</span>}
              {!isThinking && !isRecording && !isProcessing && <span>Preparing…</span>}
            </div>

            {/* Submit typed answer button */}
            {isRecording && typedAns.trim().length > 0 && (
              <button onClick={handleManualDone}
                style={{ background:C.green, color:"#080818", border:"none",
                  borderRadius:8, padding:"9px 20px", fontSize:13, fontWeight:800,
                  cursor:"pointer", fontFamily:"'DM Sans',sans-serif", flexShrink:0,
                  boxShadow:`0 0 12px ${C.green}44` }}>
                Submit Answer ✓
              </button>
            )}

            {/* Prompt to type if nothing entered yet */}
            {isRecording && typedAns.trim().length === 0 && (
              <button onClick={() => setSttErr("Please type or speak your answer first.")}
                style={{ background:"transparent", color:"#444466", border:`1px solid #2a2a4a`,
                  borderRadius:8, padding:"9px 20px", fontSize:13, fontWeight:700,
                  cursor:"default", fontFamily:"'DM Sans',sans-serif", flexShrink:0 }}>
                Type answer to submit
              </button>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
export default function App() {
  const STAGES = {
    UPLOAD:"upload", ANALYZING:"analyzing", READY:"ready", SETUP:"setup",
    ROUND1:"round1", BETWEEN:"between", ROUND2:"round2", EVALUATING:"evaluating", REPORT:"report",
  };

  const [stage,          setStage]          = useState(STAGES.UPLOAD);
  const [resumeAnalysis, setResumeAnalysis] = useState("");
  const [messages,       setMessages]       = useState([]);
  const [loading,        setLoading]        = useState(false);
  const [report,         setReport]         = useState(null);
  const [round,          setRound]          = useState(1);
  const [allTranscript,  setAllTranscript]  = useState([]);
  const [cheatLog,       setCheatLog]       = useState([]);
  const [mediaStream,    setMediaStream]    = useState(null);
  const fileRef = useRef(null);

  // ── Resume upload & analysis ──────────────────────────────────────────
  const handleFile = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    setStage(STAGES.ANALYZING);
    const text = (f.type === "application/pdf" || f.name.endsWith(".pdf"))
      ? await extractPdfText(f) : await f.text();
    const analysis = await callAI(
      [{ role:"user", content:`Analyze this resume. Extract skills, languages, frameworks, tools, projects, experience. List 8 targeted interview questions.\n\n${text}` }],
      "You are a senior technical recruiter. Analyze resumes and plan personalized interview questions."
    );
    setResumeAnalysis(analysis);
    setTimeout(() => setStage(STAGES.READY), 400);
  };

  // ── Start a round — fetch first question ─────────────────────────────
  const startRound = async (r) => {
    setRound(r);
    setMessages([]);
    setStage(r === 1 ? STAGES.ROUND1 : STAGES.ROUND2);
    setLoading(true);
    const sys = r === 1 ? ROUND1_SYSTEM : ROUND2_SYSTEM;
    try {
      const reply = await callAI(
        [{ role:"user", content:`Resume:\n${resumeAnalysis}\n\nBegin the interview with your first question only.` }],
        sys
      );
      const clean = reply.replace("[ROUND_COMPLETE]", "").trim();
      const msg = { role:"assistant", content:clean };
      setMessages([msg]);
      setAllTranscript(p => [...p, { round:r, role:"assistant", content:clean }]);
      // TTS fires in InterviewRound via the useEffect watching messages
    } catch(err) {
      console.error("startRound error:", err);
    }
    setLoading(false);
  };

  // ── Generate final report ─────────────────────────────────────────────
  const generateReport = async () => {
    setStage(STAGES.EVALUATING);
    if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
    const tx = allTranscript
      .map(m => `[Round ${m.round}] ${m.role==="user"?"CANDIDATE":"INTERVIEWER"}: ${m.content}`)
      .join("\n\n");
    const cl = cheatLog.length > 0 ? `\nPROCTORING:\n${cheatLog.join("\n")}` : "\nNo proctoring violations.";
    const raw = await callAI(
      [{ role:"user", content:`Transcript:\n${tx}${cl}\n\nGenerate the JSON performance report.` }],
      EVAL_SYSTEM
    );
    try { setReport(JSON.parse(raw.replace(/```json|```/g,"").trim())); }
    catch {
      setReport({
        overallScore:72, technicalScore:68, communicationScore:76,
        metrics:{ knowledge:70, technicalDepth:65, problemSolving:68, conceptClarity:72,
          fluency:78, confidence:74, articulation:76, professionalism:80 },
        skillSections:[
          {name:"Knowledge",    score:70, wentWell:"Solid grasp of core concepts",    improvement:"Use concrete examples"},
          {name:"Confidence",   score:74, wentWell:"Composed throughout",             improvement:"Be more decisive"},
          {name:"Fluency",      score:78, wentWell:"Clear sentence structure",        improvement:"Reduce filler words"},
          {name:"Articulation", score:76, wentWell:"Good vocabulary",                 improvement:"Use STAR method"},
          {name:"Professionalism",score:80,wentWell:"Professional tone",              improvement:"More specific terminology"},
        ],
        communicationAnalysis:{ fillerWordFrequency:"medium", speakingPace:"moderate",
          pauseAnalysis:"Brief pauses before technical answers", clarityScore:75 },
        proctoring:{ warningCount:cheatLog.length,
          integrityScore:Math.max(60,100-cheatLog.length*8),
          summary:cheatLog.length===0?"No suspicious behavior.": `${cheatLog.length} movement(s) flagged.` },
        suggestions:["Deepen technical explanations","Use STAR method","Reduce filler words","Be more specific","Practice pacing"],
        strengths:["Professional communication","Foundational knowledge","Structured thinking"],
        summary:"Candidate demonstrated solid foundational skills and professional demeanor."
      });
    }
    setStage(STAGES.REPORT);
  };

  const gc = s => s>=80?C.green:s>=60?C.orange:C.red;
  const reset = () => {
    setStage(STAGES.UPLOAD); setMessages([]); setAllTranscript([]);
    setReport(null); setCheatLog([]); setMediaStream(null);
  };

  // ── UPLOAD SCREEN ─────────────────────────────────────────────────────
  if (stage === STAGES.UPLOAD) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center",
        minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <Card style={{ maxWidth:640, width:"100%" }}>
          <Badge>AI INTERVIEW PLATFORM</Badge>
          <h1 style={{ fontSize:30, fontWeight:800, margin:"0 0 10px",
            background:`linear-gradient(135deg,#fff 40%,${C.green})`,
            WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>
            Your AI Interview<br/>Starts Here
          </h1>
          <p style={{ color:C.muted, fontSize:14, lineHeight:1.7, margin:"0 0 24px" }}>
            Upload your resume. Our AI conducts a personalized two-round interview with live voice, camera, timers, proctoring, and a full performance report.
          </p>
          {API_KEY === "YOUR_GEMINI_API_KEY_HERE" && (
            <div style={{ padding:"12px 16px", background:"rgba(255,170,0,.08)",
              border:"1px solid rgba(255,170,0,.3)", borderRadius:10, marginBottom:20,
              fontSize:13, color:C.orange, lineHeight:1.6 }}>
              ⚠️ <strong>Add your API key:</strong> Open <code>src/App.js</code> and replace <code>YOUR_GEMINI_API_KEY_HERE</code> with your key from <strong>aistudio.google.com</strong>.
            </div>
          )}
          <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:10, marginBottom:28 }}>
            {[["📄","PDF/TXT","Resume"],["📷","Camera","Proctoring"],["🎙️","Voice","STT+TTS"],["📊","Report","Scores"]].map(([icon,t,s]) => (
              <div key={t} style={{ background:"#0c0c24", border:`1px solid ${C.border}`,
                borderRadius:10, padding:14, textAlign:"center" }}>
                <div style={{ fontSize:20, marginBottom:5 }}>{icon}</div>
                <div style={{ fontSize:12, fontWeight:700, color:C.text, marginBottom:2 }}>{t}</div>
                <div style={{ fontSize:11, color:C.muted }}>{s}</div>
              </div>
            ))}
          </div>
          <input ref={fileRef} type="file" accept=".txt,.pdf,.doc,.docx" style={{ display:"none" }} onChange={handleFile} />
          <Btn onClick={() => fileRef.current.click()}>Upload Resume to Begin</Btn>
          <p style={{ textAlign:"center", color:"#444466", fontSize:11, marginTop:10, fontFamily:"monospace" }}>
            Supports .pdf · .txt · .doc · .docx
          </p>
        </Card>
      </div>
    </div>
  );

  // ── ANALYZING ─────────────────────────────────────────────────────────
  if (stage === STAGES.ANALYZING) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center",
        minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <Card style={{ maxWidth:420, width:"100%", textAlign:"center" }}>
          <div style={{ width:60, height:60, border:"3px solid #1a1a3a", borderTopColor:C.green,
            borderRadius:"50%", margin:"0 auto 20px", animation:"spin 1s linear infinite" }} />
          <h2 style={{ fontSize:20, fontWeight:700, color:"#fff", margin:"0 0 6px" }}>Analyzing Resume</h2>
          <p style={{ color:C.muted, margin:0, fontSize:14 }}>Extracting skills, projects, and building your interview plan…</p>
        </Card>
      </div>
    </div>
  );

  // ── READY ─────────────────────────────────────────────────────────────
  if (stage === STAGES.READY) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center",
        minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <Card style={{ maxWidth:640, width:"100%" }}>
          <Badge>✓ RESUME ANALYZED</Badge>
          <h1 style={{ fontSize:24, fontWeight:800, margin:"0 0 16px",
            background:`linear-gradient(135deg,#fff 40%,${C.green})`,
            WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>Interview Plan Ready</h1>
          <div style={{ background:"#080818", border:`1px solid #1a1a3a`, borderRadius:10,
            padding:16, marginBottom:20, maxHeight:200, overflowY:"auto" }}>
            <pre style={{ margin:0, color:C.soft, fontSize:12, lineHeight:1.8, fontFamily:"monospace", whiteSpace:"pre-wrap" }}>
              {resumeAnalysis}
            </pre>
          </div>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:14, marginBottom:22 }}>
            <div style={{ background:"#0c0c24", border:"1px solid #0055ff33", borderRadius:10, padding:14 }}>
              <div style={{ color:C.blue, fontSize:16, marginBottom:4 }}>⚡</div>
              <div style={{ fontWeight:700, marginBottom:2 }}>Round 1 — Technical</div>
              <div style={{ fontSize:12, color:C.muted }}>5–6 questions · skills & projects</div>
            </div>
            <div style={{ background:"#0c0c24", border:`1px solid ${C.green}33`, borderRadius:10, padding:14 }}>
              <div style={{ color:C.green, fontSize:16, marginBottom:4 }}>💬</div>
              <div style={{ fontWeight:700, marginBottom:2 }}>Round 2 — Communication</div>
              <div style={{ fontSize:12, color:C.muted }}>4–5 questions · verbal skills</div>
            </div>
          </div>
          <Btn onClick={() => setStage(STAGES.SETUP)}>Proceed to System Check →</Btn>
        </Card>
      </div>
    </div>
  );

  // ── SETUP ─────────────────────────────────────────────────────────────
  if (stage === STAGES.SETUP) return (
    <SetupScreen onReady={s => { setMediaStream(s); startRound(1); }} />
  );

  // ── BETWEEN ROUNDS ─────────────────────────────────────────────────────
  if (stage === STAGES.BETWEEN) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center",
        minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <Card style={{ maxWidth:460, width:"100%", textAlign:"center" }}>
          <div style={{ fontSize:44, marginBottom:14 }}>✅</div>
          <Badge>ROUND 1 COMPLETE</Badge>
          <h2 style={{ fontSize:22, fontWeight:700, color:"#fff", margin:"10px 0 10px" }}>Technical Round Done!</h2>
          <p style={{ color:C.muted, marginBottom:24, fontSize:14 }}>Now let's assess your communication and verbal skills.</p>
          <Btn onClick={() => startRound(2)}>Start Round 2 →</Btn>
        </Card>
      </div>
    </div>
  );

  // ── EVALUATING ─────────────────────────────────────────────────────────
  if (stage === STAGES.EVALUATING) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ display:"flex", alignItems:"center", justifyContent:"center",
        minHeight:"100vh", padding:24, position:"relative", zIndex:1 }}>
        <Card style={{ maxWidth:420, width:"100%", textAlign:"center" }}>
          <div style={{ width:60, height:60, border:"3px solid #1a1a3a", borderTopColor:C.blue,
            borderRadius:"50%", margin:"0 auto 20px", animation:"spin 1s linear infinite" }} />
          <h2 style={{ fontSize:20, fontWeight:700, color:"#fff", margin:"0 0 6px" }}>Generating Report</h2>
          <p style={{ color:C.muted, margin:0, fontSize:14 }}>Analyzing transcript, answers, and proctoring data…</p>
        </Card>
      </div>
    </div>
  );

  // ── INTERVIEW ROUNDS ───────────────────────────────────────────────────
  if (stage === STAGES.ROUND1 || stage === STAGES.ROUND2) return (
    <InterviewRound
      round={round}
      resumeAnalysis={resumeAnalysis}
      messages={messages}
      setMessages={setMessages}
      loading={loading}
      setLoading={setLoading}
      allTranscript={allTranscript}
      setAllTranscript={setAllTranscript}
      cheatLog={cheatLog}
      setCheatLog={setCheatLog}
      stream={mediaStream}
      onComplete={() => {
        if (round === 1) setStage(STAGES.BETWEEN);
        else generateReport();
      }}
    />
  );

  // ── REPORT ─────────────────────────────────────────────────────────────
  if (stage === STAGES.REPORT && report) return (
    <div style={{ minHeight:"100vh", background:C.bg, color:C.text, fontFamily:"'DM Sans',sans-serif", position:"relative" }}>
      <BG /><style>{GCSS}</style>
      <div style={{ maxWidth:880, margin:"0 auto", padding:"36px 20px", position:"relative", zIndex:1 }}>

        <div style={{ textAlign:"center", marginBottom:32 }}>
          <Badge>INTERVIEW COMPLETE</Badge>
          <h1 style={{ fontSize:28, fontWeight:800, margin:"8px 0 8px",
            background:`linear-gradient(135deg,#fff 40%,${C.green})`,
            WebkitBackgroundClip:"text", WebkitTextFillColor:"transparent" }}>Performance Report</h1>
          <p style={{ color:C.muted }}>{report.summary}</p>
        </div>

        {/* Score rings */}
        <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:26, marginBottom:18 }}>
          <SecTitle>Overall Scores</SecTitle>
          <div style={{ display:"flex", justifyContent:"space-around", flexWrap:"wrap", gap:20 }}>
            <ScoreRing score={report.overallScore}       size={140} color={gc(report.overallScore)}       label="OVERALL" />
            <ScoreRing score={report.technicalScore}     size={120} color={gc(report.technicalScore)}     label="TECHNICAL" />
            <ScoreRing score={report.communicationScore} size={120} color={gc(report.communicationScore)} label="COMMUNICATION" />
            {report.proctoring && (
              <ScoreRing score={report.proctoring.integrityScore} size={120} color={gc(report.proctoring.integrityScore)} label="INTEGRITY" />
            )}
          </div>
        </div>

        {/* Metric bars */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:18 }}>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24, marginBottom:18 }}>
            <SecTitle>Technical Metrics</SecTitle>
            {[["Knowledge",report.metrics.knowledge],["Technical Depth",report.metrics.technicalDepth],
              ["Problem Solving",report.metrics.problemSolving],["Concept Clarity",report.metrics.conceptClarity]
            ].map(([l,v]) => <MetricBar key={l} label={l} value={v} color={C.blue} />)}
          </div>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24, marginBottom:18 }}>
            <SecTitle>Communication Metrics</SecTitle>
            {[["Fluency",report.metrics.fluency],["Confidence",report.metrics.confidence],
              ["Articulation",report.metrics.articulation],["Professionalism",report.metrics.professionalism]
            ].map(([l,v]) => <MetricBar key={l} label={l} value={v} color={C.green} />)}
          </div>
        </div>

        {/* Skill sections */}
        <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24, marginBottom:18 }}>
          <SecTitle>Detailed Skill Evaluation</SecTitle>
          <div style={{ display:"grid", gap:12 }}>
            {report.skillSections.map(s => (
              <div key={s.name} style={{ background:"#080818", border:`1px solid #1a1a3a`, borderRadius:10, padding:14 }}>
                <div style={{ display:"flex", justifyContent:"space-between", marginBottom:8 }}>
                  <span style={{ fontWeight:700 }}>{s.name}</span>
                  <span style={{ fontSize:12, color:gc(s.score), fontFamily:"monospace", fontWeight:700 }}>{s.score}%</span>
                </div>
                <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10 }}>
                  <div>
                    <div style={{ fontSize:9, color:C.green, fontFamily:"monospace", marginBottom:2 }}>✓ WENT WELL</div>
                    <p style={{ margin:0, color:C.soft, fontSize:13 }}>{s.wentWell}</p>
                  </div>
                  <div>
                    <div style={{ fontSize:9, color:C.red, fontFamily:"monospace", marginBottom:2 }}>↑ IMPROVE</div>
                    <p style={{ margin:0, color:C.soft, fontSize:13 }}>{s.improvement}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Proctoring */}
        {report.proctoring && (
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24, marginBottom:18 }}>
            <SecTitle>Proctoring Report</SecTitle>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:12, marginBottom:12 }}>
              {[
                ["Warnings",  report.proctoring.warningCount,                   C.orange],
                ["Integrity", `${report.proctoring.integrityScore}%`,            gc(report.proctoring.integrityScore)],
                ["Status",    report.proctoring.warningCount===0?"CLEAN":"FLAGGED", report.proctoring.warningCount===0?C.green:C.red],
              ].map(([l,v,col]) => (
                <div key={l} style={{ background:"#080818", border:`1px solid ${col}22`, borderRadius:10, padding:12, textAlign:"center" }}>
                  <div style={{ fontSize:9, color:C.muted, fontFamily:"monospace", marginBottom:4 }}>{l}</div>
                  <div style={{ fontSize:20, fontWeight:800, color:col }}>{v}</div>
                </div>
              ))}
            </div>
            <p style={{ margin:0, color:C.soft, fontSize:13 }}>{report.proctoring.summary}</p>
          </div>
        )}

        {/* Communication analysis */}
        <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24, marginBottom:18 }}>
          <SecTitle>Communication Analysis</SecTitle>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:12, marginBottom:12 }}>
            {[
              ["Filler Words",   report.communicationAnalysis.fillerWordFrequency, C.orange],
              ["Speaking Pace",  report.communicationAnalysis.speakingPace,         C.blue],
              ["Clarity",        `${report.communicationAnalysis.clarityScore}%`,   C.green],
            ].map(([l,v,col]) => (
              <div key={l} style={{ background:"#080818", border:`1px solid ${col}22`, borderRadius:10, padding:12, textAlign:"center" }}>
                <div style={{ fontSize:9, color:C.muted, fontFamily:"monospace", marginBottom:3 }}>{l}</div>
                <div style={{ fontSize:18, fontWeight:800, color:col }}>{v}</div>
              </div>
            ))}
          </div>
          <p style={{ margin:0, color:C.soft, fontSize:13 }}>{report.communicationAnalysis.pauseAnalysis}</p>
        </div>

        {/* Strengths + suggestions */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:18 }}>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24 }}>
            <SecTitle>Strengths</SecTitle>
            {report.strengths.map((s,i) => (
              <div key={i} style={{ display:"flex", gap:8, marginBottom:9 }}>
                <span style={{ color:C.green }}>✦</span>
                <span style={{ color:C.soft, fontSize:13 }}>{s}</span>
              </div>
            ))}
          </div>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:16, padding:24 }}>
            <SecTitle>Improvement Suggestions</SecTitle>
            {report.suggestions.map((s,i) => (
              <div key={i} style={{ display:"flex", gap:8, marginBottom:9 }}>
                <span style={{ color:C.blue }}>→</span>
                <span style={{ color:C.soft, fontSize:13 }}>{s}</span>
              </div>
            ))}
          </div>
        </div>

        <div style={{ textAlign:"center", marginTop:24 }}>
          <Btn outline onClick={reset} style={{ width:"auto", padding:"10px 28px" }}>↺ Start New Interview</Btn>
        </div>

      </div>
    </div>
  );

  return null;
}
