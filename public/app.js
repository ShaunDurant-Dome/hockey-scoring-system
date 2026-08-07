// Setup WebSocket URL
const wsUrl = (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host;
let socket;
let courtStateCallback = null;
let hornCallback = null;
let connectionCallback = null;
let courtsData = {};
let matchesData = [];
let rostersData = {};
let timerIntervals = {};

// Initialize Web Socket client
function connectWebSocket() {
  socket = new WebSocket(wsUrl);

  socket.onopen = () => {
    console.log("WebSocket connected.");
    const statusEl = document.getElementById('connection-status');
    if (statusEl) {
      statusEl.textContent = "CONNECTED";
      statusEl.classList.add('connected');
    }
    if (connectionCallback) connectionCallback(true);
  };

  socket.onclose = () => {
    console.log("WebSocket disconnected. Reconnecting in 2s...");
    const statusEl = document.getElementById('connection-status');
    if (statusEl) {
      statusEl.textContent = "DISCONNECTED";
      statusEl.classList.remove('connected');
    }
    if (connectionCallback) connectionCallback(false);
    setTimeout(connectWebSocket, 2000);
  };

  socket.onerror = (err) => {
    console.error("WebSocket error:", err);
  };

  socket.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'state') {
        courtsData = data.courts;
        matchesData = data.matches || [];
        rostersData = data.rosters || {};
        if (courtStateCallback) courtStateCallback(courtsData, matchesData, rostersData);
        syncTimers();
      } else if (data.type === 'horn') {
        if (hornCallback) hornCallback(data.courtId, data.auto);
        playHorn();
      }
    } catch (e) {
      console.error("Error reading socket message:", e);
    }
  };
}

// Client-side timer interpolation (highly accurate, zero lag)
function syncTimers() {
  // Clear any active local ticks
  for (const key in timerIntervals) {
    clearInterval(timerIntervals[key]);
  }
  timerIntervals = {};

  for (const id in courtsData) {
    const court = courtsData[id];
    const timerElement = document.getElementById(`timer-court-${id}`);
    if (!timerElement) continue;

    const renderTime = (seconds) => {
      const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
      const secs = (seconds % 60).toString().padStart(2, '0');
      timerElement.textContent = `${mins}:${secs}`;
    };

    if (court.timerRunning && court.timerStartedAt) {
      timerElement.classList.remove('timer-stopped');
      
      const calculateRemaining = () => {
        const elapsed = Math.floor((Date.now() - court.timerStartedAt) / 1000);
        return Math.max(0, court.timeRemaining - elapsed);
      };
      
      renderTime(calculateRemaining());

      // Set smooth interval for this timer text
      timerIntervals[id] = setInterval(() => {
        const rem = calculateRemaining();
        renderTime(rem);
        if (rem === 0) {
          timerElement.classList.add('timer-stopped');
          clearInterval(timerIntervals[id]);
        }
      }, 100);
    } else {
      timerElement.classList.add('timer-stopped');
      renderTime(court.timeRemaining);
    }
  }
}

// Web Audio API Horn Synthesizer (No downloads, offline-ready)
let audioCtx = null;
function initAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
}

function playHorn() {
  try {
    initAudio();
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') {
      audioCtx.resume();
    }

    const duration = 1.6; // duration of horn in seconds
    const now = audioCtx.currentTime;

    // Volume Node with fast ramp-up and exponential ramp-down
    const mainGain = audioCtx.createGain();
    mainGain.gain.setValueAtTime(0.001, now);
    mainGain.gain.linearRampToValueAtTime(0.7, now + 0.05); // quick fade in
    mainGain.gain.setValueAtTime(0.7, now + duration - 0.3);
    mainGain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    // Warm filters for arena acoustics
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(900, now);

    // Multi-frequency drone layered synthesis
    const osc1 = audioCtx.createOscillator();
    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(110, now); // low pitch fundamental

    const osc2 = audioCtx.createOscillator();
    osc2.type = 'square';
    osc2.frequency.setValueAtTime(138, now); // detuned growl

    const osc3 = audioCtx.createOscillator();
    osc3.type = 'sawtooth';
    osc3.frequency.setValueAtTime(220, now); // octave overtone

    // Connect
    osc1.connect(mainGain);
    osc2.connect(mainGain);
    osc3.connect(mainGain);
    mainGain.connect(filter);
    filter.connect(audioCtx.destination);

    // Start/Stop
    osc1.start(now);
    osc2.start(now);
    osc3.start(now);

    osc1.stop(now + duration);
    osc2.stop(now + duration);
    osc3.stop(now + duration);
  } catch (err) {
    console.warn("Audio Context could not play sound. Make sure user interacts with page first:", err);
  }
}

// Action send helper
function sendAction(actionObj) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(actionObj));
  } else {
    console.error("Socket not connected. Cannot send action:", actionObj);
  }
}

// Global Exports
window.connectWebSocket = connectWebSocket;
window.sendAction = sendAction;
window.playHorn = playHorn;
window.initAudio = initAudio;

// Setup callback registers
window.onCourtState = (callback) => { courtStateCallback = callback; };
window.onHornTriggered = (callback) => { hornCallback = callback; };
window.onConnectionChange = (callback) => { connectionCallback = callback; };
