const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 7777;
const DB_PATH = path.join(__dirname, 'db.json');

// Serve static files from 'public' folder
app.use(express.static(path.join(__dirname, 'public')));

// Default court configuration template
const courtDefaults = (id) => ({
  courtId: id,
  activeMatchId: null,
  gameNumber: "",
  division: "",
  gameType: "Round Robin",
  teamA: `Court ${id} Home`,
  teamB: `Court ${id} Away`,
  scoreA: 0,
  scoreB: 0,
  timeRemaining: 1200, // 20 minutes in seconds
  timerRunning: false,
  timerStartedAt: null,
  period: "1st Half",
  status: "Warmup" // Warmup, Live, Halftime, Finished
});

// Default database structure
let db = {
  matches: [],
  courts: {
    1: courtDefaults(1),
    2: courtDefaults(2),
    3: courtDefaults(3)
  },
  rosters: {}
};

// Database persistence helpers
function loadDatabase() {
  try {
    if (fs.existsSync(DB_PATH)) {
      const content = fs.readFileSync(DB_PATH, 'utf8');
      const loaded = JSON.parse(content);
      
      // Merge matches and courts safety checks
      db.matches = loaded.matches || [];
      db.courts = loaded.courts || {};
      db.rosters = loaded.rosters || {};
      
      // Ensure courts are initialized properly and any running timers are paused (safety after crash/restart)
      for (let i = 1; i <= 3; i++) {
        if (!db.courts[i]) {
          db.courts[i] = courtDefaults(i);
        } else {
          db.courts[i].timerRunning = false;
          db.courts[i].timerStartedAt = null;
        }
      }
      console.log('Database loaded successfully from db.json.');
    } else {
      saveDatabase();
      console.log('Created fresh db.json database.');
    }
  } catch (err) {
    console.error('Error loading database file. Restoring memory defaults:', err);
    saveDatabase();
  }
}

function saveDatabase() {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to write database file:', err);
  }
}

// Load database immediately at startup
loadDatabase();

// Sync live court status into its mapped match object
function syncLiveScoreToMatch(courtId) {
  const court = db.courts[courtId];
  if (court && court.activeMatchId) {
    const match = db.matches.find(m => m.id === court.activeMatchId);
    if (match) {
      match.scoreA = court.scoreA;
      match.scoreB = court.scoreB;
      match.status = 'live';
      match.period = court.period;
    }
  }
}

// Helper: Broadcast state or direct commands to all clients
function broadcast(messageObj) {
  const payload = JSON.stringify(messageObj);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function broadcastState() {
  broadcast({
    type: 'state',
    courts: db.courts,
    matches: db.matches,
    rosters: db.rosters || {}
  });
}

// Timer management interval (runs on server to ensure state authority)
setInterval(() => {
  let changed = false;
  const now = Date.now();

  for (const id in db.courts) {
    const court = db.courts[id];
    if (court.timerRunning && court.timerStartedAt) {
      const elapsed = Math.floor((now - court.timerStartedAt) / 1000);
      if (elapsed >= 1) {
        court.timeRemaining = Math.max(0, court.timeRemaining - elapsed);
        court.timerStartedAt = now; // update base timestamp

        // Timer finished
        if (court.timeRemaining === 0) {
          court.timerRunning = false;
          court.timerStartedAt = null;
          court.status = "Finished";
          // Trigger automatic buzzer sound for this court
          broadcast({ type: 'horn', courtId: court.courtId, auto: true });
        }
        changed = true;
      }
    }
  }

  if (changed) {
    saveDatabase();
    broadcastState();
  }
}, 500);

// WebSocket Connections
wss.on('connection', (ws) => {
  // Send current database state to newly connected client immediately
  ws.send(JSON.stringify({
    type: 'state',
    courts: db.courts,
    matches: db.matches,
    rosters: db.rosters || {}
  }));

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      const court = db.courts[data.courtId];

      switch (data.action) {
        case 'update_score':
          if (court) {
            if (data.team === 'A') {
              court.scoreA = Math.max(0, court.scoreA + data.value);
            } else if (data.team === 'B') {
              court.scoreB = Math.max(0, court.scoreB + data.value);
            }
            syncLiveScoreToMatch(data.courtId);
            saveDatabase();
            broadcastState();
          }
          break;

        case 'set_timer':
          if (court) {
            court.timerRunning = data.running;
            if (data.running) {
              court.timerStartedAt = Date.now();
              if (court.status === 'Warmup' || court.status === 'Finished') {
                court.status = 'Live';
              }
            } else {
              // Pause: commit accumulated time
              if (court.timerStartedAt) {
                const elapsed = Math.floor((Date.now() - court.timerStartedAt) / 1000);
                court.timeRemaining = Math.max(0, court.timeRemaining - elapsed);
              }
              court.timerStartedAt = null;
            }
            syncLiveScoreToMatch(data.courtId);
            saveDatabase();
            broadcastState();
          }
          break;

        case 'reset_timer':
          if (court) {
            court.timerRunning = false;
            court.timerStartedAt = null;
            court.timeRemaining = data.duration;
            syncLiveScoreToMatch(data.courtId);
            saveDatabase();
            broadcastState();
          }
          break;

        case 'update_meta':
          if (court) {
            if (data.teamA !== undefined) court.teamA = data.teamA;
            if (data.teamB !== undefined) court.teamB = data.teamB;
            if (data.period !== undefined) court.period = data.period;
            if (data.status !== undefined) court.status = data.status;
            syncLiveScoreToMatch(data.courtId);
            saveDatabase();
            broadcastState();
          }
          break;

        case 'trigger_horn':
          if (court) {
            broadcast({ type: 'horn', courtId: court.courtId, auto: false });
          }
          break;

        case 'reset_court':
          if (court) {
            // If there's an active match loaded, reset it to 'scheduled' or 'completed'
            if (court.activeMatchId) {
              const match = db.matches.find(m => m.id === court.activeMatchId);
              if (match) {
                match.status = 'scheduled';
                match.scoreA = 0;
                match.scoreB = 0;
              }
            }
            db.courts[data.courtId] = courtDefaults(data.courtId);
            saveDatabase();
            broadcastState();
          }
          break;

        case 'reset_all':
          // Reset all courts and clear schedule database
          db = {
            matches: [],
            courts: {
              1: courtDefaults(1),
              2: courtDefaults(2),
              3: courtDefaults(3)
            }
          };
          saveDatabase();
          broadcastState();
          break;

        // NEW LEAGUE/SCHEDULER ACTIONS
        case 'add_match':
          const newMatch = {
            id: 'm_' + Date.now() + '_' + Math.floor(Math.random()*1000),
            date: data.date || new Date().toISOString().split('T')[0],
            time: data.time || '18:00',
            courtId: parseInt(data.courtId) || 1,
            gameNumber: data.gameNumber || "",
            division: data.division || "Pro",
            gameType: data.gameType || "Round Robin",
            teamA: data.teamA || `Team A`,
            teamB: data.teamB || `Team B`,
            scoreA: 0,
            scoreB: 0,
            status: 'scheduled', // scheduled, live, completed
            period: '1st Half'
          };
          db.matches.push(newMatch);
          saveDatabase();
          broadcastState();
          break;

        case 'delete_match':
          db.matches = db.matches.filter(m => m.id !== data.matchId);
          // If it was live on a court, detach it
          for (let i = 1; i <= 3; i++) {
            if (db.courts[i].activeMatchId === data.matchId) {
              db.courts[i].activeMatchId = null;
            }
          }
          saveDatabase();
          broadcastState();
          break;

        case 'load_match_to_court':
          const targetCourt = db.courts[data.courtId];
          const targetMatch = db.matches.find(m => m.id === data.matchId);
          if (targetCourt && targetMatch) {
            // Stop any existing timer
            targetCourt.timerRunning = false;
            targetCourt.timerStartedAt = null;

            // Map match to court
            targetCourt.activeMatchId = targetMatch.id;
            targetCourt.gameNumber = targetMatch.gameNumber || "";
            targetCourt.division = targetMatch.division || "";
            targetCourt.gameType = targetMatch.gameType || "Round Robin";
            targetCourt.teamA = targetMatch.teamA;
            targetCourt.teamB = targetMatch.teamB;
            targetCourt.scoreA = targetMatch.scoreA;
            targetCourt.scoreB = targetMatch.scoreB;
            targetCourt.timeRemaining = 1200; // Reset timer to 20m default
            targetCourt.period = '1st Half';
            targetCourt.status = 'Warmup';

            // Mark match as live
            targetMatch.status = 'live';
            targetMatch.courtId = parseInt(data.courtId);

            saveDatabase();
            broadcastState();
          }
          break;

        case 'complete_match':
          // Can be called by court or matchId
          let matchToComplete = null;
          if (data.courtId && db.courts[data.courtId]) {
            const activeC = db.courts[data.courtId];
            if (activeC.activeMatchId) {
              matchToComplete = db.matches.find(m => m.id === activeC.activeMatchId);
              // Save scores
              if (matchToComplete) {
                matchToComplete.scoreA = activeC.scoreA;
                matchToComplete.scoreB = activeC.scoreB;
              }
              // Reset court
              db.courts[data.courtId] = courtDefaults(data.courtId);
            }
          } else if (data.matchId) {
            matchToComplete = db.matches.find(m => m.id === data.matchId);
            // If it is active on a court, reset that court
            for (let i = 1; i <= 3; i++) {
              if (db.courts[i].activeMatchId === data.matchId) {
                db.courts[i] = courtDefaults(i);
              }
            }
          }

          if (matchToComplete) {
            matchToComplete.status = 'completed';
            matchToComplete.period = 'Full Time';
            saveDatabase();
            broadcastState();
          }
          break;

        case 'save_player': {
          const { teamName, player } = data;
          if (teamName && player) {
            db.rosters = db.rosters || {};
            if (!db.rosters[teamName]) {
              db.rosters[teamName] = [];
            }
            
            const pNum = parseInt(player.number);
            const pName = (player.name || '').trim();
            const pPos = (player.position || 'Forward').trim();
            const pGoals = parseInt(player.goals) || 0;
            
            const existingIdx = db.rosters[teamName].findIndex(p => p.number === pNum);
            if (existingIdx !== -1) {
              db.rosters[teamName][existingIdx] = { number: pNum, name: pName, position: pPos, goals: pGoals };
            } else {
              db.rosters[teamName].push({ number: pNum, name: pName, position: pPos, goals: pGoals });
            }
            
            db.rosters[teamName].sort((a, b) => a.number - b.number);
            saveDatabase();
            broadcastState();
          }
          break;
        }

        case 'delete_player': {
          const { teamName, number } = data;
          if (teamName && db.rosters && db.rosters[teamName]) {
            db.rosters[teamName] = db.rosters[teamName].filter(p => p.number !== parseInt(number));
            saveDatabase();
            broadcastState();
          }
          break;
        }
          
        default:
          console.warn('Unknown action received:', data.action);
      }
    } catch (err) {
      console.error('Error processing message:', err);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(`Indoor Hockey Scoreboard server is running!`);
  console.log(`Access local portal at: http://localhost:${PORT}`);
  console.log(`====================================================`);
});
