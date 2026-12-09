const params = new URLSearchParams(window.location.search);
const urlRoomCode = params.get('room');

// Check if this is a refresh (we've already loaded with this room code)
const loadedRoom = sessionStorage.getItem('loadedRoom');
const roomCode = (loadedRoom === urlRoomCode) ? null : urlRoomCode;

// Game state
let myColor = null;
let myRole = null;
let mySocketId = null;
let currentRoom = null;
let channel = null;

console.log('[game.js] Loaded. roomCode:', roomCode);

// --- Join URL and game mode controls ---
const joinUrlDiv = document.getElementById('join-url');
const copyUrlBtn = document.getElementById('copy-url-btn');

// Display the join URL
if (joinUrlDiv) {
  const joinUrl = window.location.href;
  joinUrlDiv.textContent = joinUrl;
}

// Copy URL button
if (copyUrlBtn) {
  copyUrlBtn.onclick = () => {
    const joinUrl = window.location.href;
    navigator.clipboard.writeText(joinUrl).then(() => {
      copyUrlBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyUrlBtn.textContent = 'Copy URL';
      }, 2000);
    }).catch(err => {
      console.error('Failed to copy URL:', err);
      alert('Failed to copy URL');
    });
  };
}

// Play vs AI controls
const playAiButtons = document.querySelectorAll('#play-ai-btn');
playAiButtons.forEach((button) => {
  button.disabled = false;
  button.textContent = 'Play vs AI';
  button.onclick = startAiMode;
});

// Mobile burger button functionality
const burgerBtn = document.getElementById('burger-btn');
const mobileMenu = document.getElementById('mobile-menu');
const mobileMenuOverlay = document.getElementById('mobile-menu-overlay');

if (burgerBtn && mobileMenu && mobileMenuOverlay) {
  burgerBtn.onclick = () => {
    mobileMenu.classList.toggle('open');
    mobileMenuOverlay.classList.toggle('open');
  };

  mobileMenuOverlay.onclick = () => {
    mobileMenu.classList.remove('open');
    mobileMenuOverlay.classList.remove('open');
  };
}

// API URL for Pusher events
const apiUrl = window.location.origin === 'http://localhost:3000'
  ? 'http://localhost:3001/api/game'
  : '/api/game';

console.log('[game.js] API URL:', apiUrl);

// --- Room Logic ---
// Generate random room code
function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

// Initialize room on load
function initializeRoom() {
  console.log('[game.js] initializeRoom called. roomCode:', roomCode);

  if (roomCode) {
    // Join existing room
    currentRoom = roomCode;
    sessionStorage.setItem('loadedRoom', roomCode);
    console.log('[game.js] Joining existing room:', currentRoom);
  } else {
    // Create new room
    currentRoom = generateRoomCode();
    console.log('[game.js] Created new room:', currentRoom);

    // Update URL
    const url = new URL(window.location.href);
    url.searchParams.set('room', currentRoom);
    window.history.replaceState({}, '', url);

    // Update join URL display
    if (joinUrlDiv) {
      joinUrlDiv.textContent = url.href;
    }
  }

  // Only subscribe if not already subscribed
  if (!channel) {
    // Subscribe to Pusher public channel (no auth needed)
    channel = pusher.subscribe(`game-${currentRoom}`);
    console.log('[game.js] Subscribed to Pusher channel:', `game-${currentRoom}`);

    // Listen for subscription succeeded
    channel.bind('pusher:subscription_succeeded', () => {
      console.log('[game.js] Subscription succeeded');
      mySocketId = pusher.connection.socket_id;
      console.log('[game.js] My socket ID:', mySocketId);

      // Notify server that I joined (with retry for cold starts)
      const joinWithRetry = async (retries = 3) => {
        for (let i = 0; i < retries; i++) {
          try {
            const res = await fetch(`${apiUrl}/joined`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ room: currentRoom, socketId: mySocketId })
            });
            const data = await res.json();
            console.log('[game.js] Joined response:', data);
            if (data.color) {
              myColor = data.color;
              sessionStorage.setItem('myAssignedColor', myColor);
            }
            if (data.role) {
              myRole = data.role;
              sessionStorage.setItem('myRole', myRole);
            }
            if (data.playerCount === 2) {
              statusDiv.textContent = 'Opponent joined - starting game...';
              // Start game locally if not already started
              setTimeout(() => {
                if (!gameStarted) {
                  startGameLocally();
                }
              }, 500);
            }
            return;
          } catch (err) {
            console.error('[game.js] Join error attempt', i + 1, ':', err);
            if (i < retries - 1) {
              await new Promise(r => setTimeout(r, 1000));
            }
          }
        }
        console.error('[game.js] Failed to join after retries');
      };
      joinWithRetry();
    });
  }

  // Listen for start game
  channel.bind('startGame', (data) => {
    console.log('[game.js] startGame event received:', data);
    // Unsubscribe first to prevent duplicate handlers
    channel.unbind('startGame');
    handleStartGame(data);
  });

  // Listen for player joined
  channel.bind('playerJoined', (data) => {
    console.log('[game.js] playerJoined event received:', data);
    if (data.playerCount === 2) {
      statusDiv.textContent = 'Opponent joined - starting game...';
      // Start game locally since server stateless may lose track
      setTimeout(() => {
        if (!gameStarted) {
          startGameLocally();
        }
      }, 500);
    } else {
      statusDiv.textContent = `You are in the room (${data.playerCount}/2 players). Send URL to opponent.`;
    }
  });

  // Listen for sync board (moves)
  channel.bind('syncBoard', (data) => {
    console.log('[game.js] syncBoard event received');
    handleSyncBoard(data);
  });

  // Listen for opponent left
  channel.bind('opponentLeft', () => {
    console.log('[game.js] opponentLeft event received');
    const myPoints = countPieces(myColor);
    showEndGameScreen(`Opponent left. You win!`, myPoints);
  });

  // Listen for chat messages
  channel.bind('chatMessage', (data) => {
    console.log('[game.js] chatMessage received:', data);
    appendChatMessage(data.sender, data.msg);
  });
}



// Handle start game
function handleStartGame({ colorAssignments, firstTurn, board: serverBoard, moveHistory: serverHistory, roles, lastMove: serverLastMove }) {
  if (aiMode) return;
  console.log('[game.js] handleStartGame:', { colorAssignments, firstTurn, roles });

  // Assign my color from server
  if (colorAssignments && mySocketId in colorAssignments) {
    myColor = colorAssignments[mySocketId];
    sessionStorage.setItem('myAssignedColor', myColor);
    console.log('[game.js] Assigned myColor from server:', myColor);
  }
  if (roles && roles[mySocketId]) {
    myRole = roles[mySocketId];
    sessionStorage.setItem('myRole', myRole);
    console.log('[game.js] Assigned myRole from server:', myRole);
  } else {
    // Fallback if roles not provided
    myRole = myColor === 'red' ? 'Player 1' : 'Player 2';
    sessionStorage.setItem('myRole', myRole);
    console.log('[game.js] Fallback myRole:', myRole);
  }

  currentPlayer = firstTurn || 'black';
  isMyTurn = (myColor === currentPlayer);
  gameStarted = true;
  gameEnded = false;

  if (serverBoard) board = JSON.parse(JSON.stringify(serverBoard));
  if (serverHistory) moveHistory = [...serverHistory];
  if (serverLastMove) lastMove = serverLastMove;
  else lastMove = null;

  renderBoard();
  renderMoveHistory();
  highlightLastMove();
  updateStatus();
  checkGameOver();
}

// Handle sync board
function handleSyncBoard({ board: serverBoard, currentPlayer: serverCurrent, moveHistory: serverHistory, lastMove: serverLastMove, color, role, from, to, move }) {
  if (aiMode) return;
  console.log('[game.js] handleSyncBoard event received:', { from, to, move, serverCurrent });

  // Use server board as source of truth
  if (serverBoard) {
    board = serverBoard;
  }

  if (serverCurrent) currentPlayer = serverCurrent;
  if (serverHistory) moveHistory = [...serverHistory];
  if (serverLastMove) lastMove = serverLastMove;
  if (color) {
    myColor = color;
    sessionStorage.setItem('myAssignedColor', myColor);
  }
  if (role) {
    myRole = role;
    sessionStorage.setItem('myRole', myRole);
  }

  selected = null;
  validMoves = [];
  gameStarted = true;
  isMyTurn = (myColor === currentPlayer);
  renderBoard();
  renderMoveHistory();
  highlightLastMove();
  updateStatus();
  checkGameOver();
}

// --- Move history panel ---
let moveHistoryElem = document.getElementById('move-history');
const boardSize = 8;
const boardDiv = document.getElementById('game-board');
const statusDiv = document.getElementById('game-status');
const printBtn = document.getElementById('print-btn');

// --- Move history panel logic ---
function renderMoveHistory() {
  if (!moveHistoryElem) {
    console.warn('[game.js] moveHistoryElem not found, skipping renderMoveHistory');
    return;
  }
  
  moveHistoryElem.innerHTML = '';
  let moves = moveHistory || [];
  for (let i = 0; i < moves.length; i++) {
    const li = document.createElement('li');
    li.textContent = moves[i];
    moveHistoryElem.appendChild(li);
  }
}

// --- Add Leave Game button ---
let leaveBtn = document.getElementById('leave-btn');
if (!leaveBtn) {
  leaveBtn = document.createElement('button');
  leaveBtn.id = 'leave-btn';
  leaveBtn.textContent = 'Leave Game';
  printBtn.parentNode.appendChild(leaveBtn);
}

leaveBtn.onclick = () => {
  console.log('[game.js] Leave Game clicked');
  fetch(`${apiUrl}/left`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: currentRoom || roomCode, socketId: mySocketId })
  });
  window.location.href = '/';
};

// --- Chat elements ---
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const chatMessages = document.getElementById('chat-messages');

let board = [];
let currentPlayer = 'black'; // Black goes first by default
let selected = null;
let validMoves = [];
let moveHistory = [];
let isMyTurn = false;
let gameStarted = false;
let gameEnded = false;

// Player-vs-AI state
let aiMode = false;
let aiWorker = null;
let aiThinking = false;
let aiSnapshotBoard = null;
let aiHumanStart = null;

// Animation and highlight state
let lastMove = null; // {from: {row,col}, to: {row,col}}

// Restore initial board and move history if coming from lobby
const startBoard = sessionStorage.getItem('startBoard');
const startMoveHistory = sessionStorage.getItem('startMoveHistory');
const startFirstTurn = sessionStorage.getItem('startFirstTurn');

// Get my socket id after connecting
pusher.connection.bind('connected', () => {
  mySocketId = pusher.connection.socket_id;
  console.log('[game.js] Pusher connected. socket.id:', mySocketId);
});

// Handle connection errors
pusher.connection.bind('error', (error) => {
  console.error('[game.js] Pusher connection error:', error);
  statusDiv.textContent = 'Connection error. Please refresh the page.';
});

pusher.connection.bind('disconnected', () => {
  console.log('[game.js] Pusher disconnected');
  statusDiv.textContent = 'Disconnected from server.';
});



// Initialize board with pieces
function initBoard() {
  console.log('[game.js] initBoard called');
  board = [];
  for (let row = 0; row < boardSize; row++) {
    let rowArr = [];
    for (let col = 0; col < boardSize; col++) {
      if ((row + col) % 2 === 1) {
        if (row < 3) rowArr.push({ color: 'black', king: false });
        else if (row > 4) rowArr.push({ color: 'red', king: false });
        else rowArr.push(null);
      } else {
        rowArr.push(null);
      }
    }
    board.push(rowArr);
  }
  currentPlayer = 'black';
  selected = null;
  validMoves = [];
  moveHistory = [];
  lastMove = null;
  renderBoard();
  renderMoveHistory();
  highlightLastMove();
  updateStatus();
}

// If coming from lobby, use the board and move history from sessionStorage
if (startBoard) {
  console.log('[game.js] startBoard found in sessionStorage');
  board = JSON.parse(startBoard);
  moveHistory = startMoveHistory ? JSON.parse(startMoveHistory) : [];
  currentPlayer = startFirstTurn || 'black';
  gameStarted = true;
  renderBoard();
  renderMoveHistory();
  highlightLastMove();
  updateStatus();
  sessionStorage.removeItem('startBoard');
  sessionStorage.removeItem('startMoveHistory');
  sessionStorage.removeItem('startFirstTurn');
  myRole = sessionStorage.getItem('myRole') || null;
}

// --- Animation helpers ---
function getSquareElement(row, col) {
  return boardDiv.querySelector(`.square[data-row="${row}"][data-col="${col}"]`);
}
function getPieceElement(row, col) {
  const sq = getSquareElement(row, col);
  return sq ? sq.querySelector('.piece') : null;
}

// Animate a move from (fromRow,fromCol) to (toRow,toCol)
function animateMove(from, to, callback) {
  const fromSq = getSquareElement(from.row, from.col);
  const toSq = getSquareElement(to.row, to.col);
  if (!fromSq || !toSq) { callback && callback(); return; }
  const piece = fromSq.querySelector('.piece');
  if (!piece) { callback && callback(); return; }

  // Get boardDiv's position for absolute offset
  const fromRect = fromSq.getBoundingClientRect();
  const toRect = toSq.getBoundingClientRect();

  // Clone the piece for animation
  const animPiece = piece.cloneNode(true);
  animPiece.classList.add('moving');
  animPiece.style.position = 'fixed';
  animPiece.style.left = fromRect.left + 'px';
  animPiece.style.top = fromRect.top + 'px';
  animPiece.style.width = fromRect.width + 'px';
  animPiece.style.height = fromRect.height + 'px';
  animPiece.style.pointerEvents = 'none';
  animPiece.style.zIndex = 1000;
  // Add smooth transition
  animPiece.style.transition = 'transform 1.2s cubic-bezier(0.22, 0.61, 0.36, 1)';
  document.body.appendChild(animPiece);

  // Hide original piece during animation
  piece.style.visibility = 'hidden';

  // Animate to destination
  requestAnimationFrame(() => {
    animPiece.style.transform = `translate(${toRect.left - fromRect.left}px, ${toRect.top - fromRect.top}px)`;
  });

  setTimeout(() => {
    document.body.removeChild(animPiece);
    piece.style.visibility = '';
    callback && callback();
  }, 1200); // Increased duration for smoother animation
}

// --- Highlight last moved checker ---
function highlightLastMove() {
  // Remove old highlights
  boardDiv.querySelectorAll('.last-move').forEach(el => el.classList.remove('last-move'));
  if (lastMove && lastMove.to) {
    const sq = getSquareElement(lastMove.to.row, lastMove.to.col);
    if (sq) sq.classList.add('last-move');
  }
}

// Render the board (red always on bottom, black always on top)
function renderBoard() {
  boardDiv.innerHTML = '';
  boardDiv.style.display = 'grid';
  boardDiv.style.gridTemplate = `repeat(${boardSize}, 1fr) / repeat(${boardSize}, 1fr)`;

  // Always render red at the bottom, black at the top
  for (let displayRow = 0; displayRow < boardSize; displayRow++) {
    let row = boardSize - 1 - displayRow; // flip so red is always at the bottom
    for (let col = 0; col < boardSize; col++) {
      const square = document.createElement('div');
      square.className = 'square ' + ((row + col) % 2 === 1 ? 'dark' : 'light');
      square.dataset.row = row;
      square.dataset.col = col;

      // Highlight last move
      if (lastMove && lastMove.to && lastMove.to.row === row && lastMove.to.col === col) {
        square.classList.add('last-move');
      }

      if (selected && selected.row === row && selected.col === col) {
        square.classList.add('selected');
      }
      if (validMoves.some(m => m.row === row && m.col === col)) {
        square.classList.add('valid-move');
      }

      const piece = board[row][col];
      if (piece) {
        const pieceDiv = document.createElement('div');
        pieceDiv.className = 'piece ' + piece.color + (piece.king ? ' king' : '');
        square.appendChild(pieceDiv);
      }

      square.addEventListener('click', onSquareClick);
      // Add touch support for mobile
      square.addEventListener('touchend', function(e) {
        e.preventDefault(); // Prevents simulated mouse events
        onSquareClick({ currentTarget: square });
      }, { passive: false });

      boardDiv.appendChild(square);
    }
  }
}

// --- Auto double-jump logic with animation and server sync ---
function performMoveWithAnimation(from, to, move, callback) {
  animateMove(from, to, () => {
    const becameKing = doMove(from, to, move);
    renderBoard();
    highlightLastMove();
    setTimeout(() => {
      const piece = board[to.row][to.col];
      if (move && move.jump && piece && !becameKing) {
        if (!aiMode) {
          sendMoveToServer(from, to, move);
        }
        const jumps = getValidMoves(to.row, to.col, true);
        if (jumps.length > 0) {
          const nextJump = jumps[0];
          lastMove = { from: { ...to }, to: { row: nextJump.row, col: nextJump.col } };
          performMoveWithAnimation(
            { row: to.row, col: to.col },
            { row: nextJump.row, col: nextJump.col },
            nextJump,
            callback
          );
          return;
        }
      } else {
        if (!aiMode) {
          sendMoveToServer(from, to, move);
        }
      }
      callback && callback();
    }, 100);
  });
}

// Actually update the board for a move (no animation)
function doMove(from, to, move) {
  const piece = board[from.row][from.col];
  board[to.row][to.col] = piece;
  board[from.row][from.col] = null;
  // King me
  let becameKing = false;
  if ((piece.color === 'red' && to.row === 0) || (piece.color === 'black' && to.row === boardSize - 1)) {
    if (!piece.king) {
      piece.king = true;
      becameKing = true;
    }
  }
  // Remove jumped piece
  if (move && move.jump && move.jumped) {
    board[move.jumped.row][move.jumped.col] = null;
  }
  return becameKing;
}

// Get valid moves for a piece
function getValidMoves(row, col, onlyJumps = false) {
  const piece = board[row][col];
  if (!piece) return [];
  const directions = [];
  if (piece.color === 'red' || piece.king) directions.push([-1, -1], [-1, 1]);
  if (piece.color === 'black' || piece.king) directions.push([1, -1], [1, 1]);
  let moves = [], jumps = [];
  for (const [dr, dc] of directions) {
    const [r1, c1] = [row + dr, col + dc];
    const [r2, c2] = [row + dr * 2, col + dc * 2];
    if (isInBounds(r1, c1) && !board[r1][c1] && !onlyJumps)
      moves.push({ row: r1, col: c1, jump: false });
    if (isInBounds(r2, c2) && board[r1][c1] && board[r1][c1].color !== piece.color && !board[r2][c2])
      jumps.push({ row: r2, col: c2, jump: true, jumped: { row: r1, col: c1 } });
  }
  return jumps.length > 0 ? jumps : moves;
}

function isInBounds(row, col) {
  return row >= 0 && row < boardSize && col >= 0 && col < boardSize;
}

function hasAnyJumps(color) {
  for (let row = 0; row < boardSize; row++)
    for (let col = 0; col < boardSize; col++)
      if (board[row][col] && board[row][col].color === color && getValidMoves(row, col, true).length > 0)
        return true;
  return false;
}

// --- Player vs AI helpers ---
function cloneBoardForWorker() {
  return board.map((row) => row.map((cell) => cell ? { color: cell.color, king: !!cell.king } : null));
}

function performAiHumanStep(from, to, move) {
  animateMove(from, to, () => {
    const becameKing = doMove(from, to, move);
    renderBoard();
    highlightLastMove();
    setTimeout(() => {
      const piece = board[to.row][to.col];
      if (move && move.jump && piece && !becameKing) {
        const jumps = getValidMoves(to.row, to.col, true);
        if (jumps.length > 0) {
          selected = { row: to.row, col: to.col };
          validMoves = jumps;
          lastMove = { from: { ...from }, to: { ...to } };
          renderBoard();
          highlightLastMove();
          return;
        }
      }
      finishAiHumanTurn(to);
    }, 100);
  });
}

function finishAiHumanTurn(finalTo) {
  const start = aiHumanStart || finalTo;
  moveHistory.push(`Red: (${start.row},${start.col}) → (${finalTo.row},${finalTo.col})`);
  aiHumanStart = null;
  selected = null;
  validMoves = [];
  currentPlayer = 'black';
  isMyTurn = false;
  lastMove = { from: { ...start }, to: { ...finalTo } };
  renderBoard();
  highlightLastMove();
  renderMoveHistory();
  updateStatus();
  requestAiMove();
}

function startAiMode() {
  console.log('[game.js] Starting player vs AI mode');
  aiMode = true;
  myColor = 'red';
  myRole = 'You vs AI';
  currentPlayer = 'red';
  gameStarted = true;
  gameEnded = false;
  aiThinking = false;
  aiSnapshotBoard = null;
  aiHumanStart = null;
  moveHistory = [];

  if (channel && typeof channel.unsubscribe === 'function') {
    try { channel.unsubscribe(); } catch (err) { console.warn('[game.js] channel unsubscribe failed', err); }
    channel = null;
  }
  currentRoom = null;

  initBoard();
  currentPlayer = 'red';
  isMyTurn = true;
  selected = null;
  validMoves = [];
  initAiWorker();
  updateStatus();
}

function initAiWorker() {
  if (aiWorker) return;
  aiWorker = new Worker('js/engine/worker.mjs', { type: 'module' });
  aiWorker.onmessage = handleAiWorkerMessage;
  aiWorker.onerror = (event) => {
    console.error('[game.js] AI worker error', event);
    aiThinking = false;
    statusDiv.textContent = 'AI engine error. Please refresh and try again.';
  };
}

function requestAiMove() {
  if (!aiMode || gameEnded || aiThinking) return;
  if (!aiWorker) initAiWorker();
  aiThinking = true;
  statusDiv.textContent = 'AI is thinking...';
  aiWorker.postMessage({
    type: 'aiTurn',
    board: cloneBoardForWorker(),
    turn: currentPlayer,
    timeMs: 900
  });
}

function engineIndexToRc(index) {
  return { row: index >> 3, col: index & 7 };
}

function performEngineMove(engineMove, callback) {
  const steps = engineMove.steps.map((step) => ({
    from: engineIndexToRc(step.from),
    to: engineIndexToRc(step.to),
    jump: step.jumped != null,
    jumped: step.jumped == null ? null : engineIndexToRc(step.jumped)
  }));

  let stepIndex = 0;
  const runStep = () => {
    if (stepIndex >= steps.length) {
      finishEngineMove(engineMove, callback);
      return;
    }
    const step = steps[stepIndex++];
    lastMove = { from: { ...step.from }, to: { ...step.to } };
    animateMove(step.from, step.to, () => {
      const piece = board[step.from.row][step.from.col];
      board[step.to.row][step.to.col] = piece;
      board[step.from.row][step.from.col] = null;
      if (step.jumped) {
        board[step.jumped.row][step.jumped.col] = null;
      }
      renderBoard();
      highlightLastMove();
      setTimeout(runStep, 100);
    });
  };
  runStep();
}

function finishEngineMove(engineMove, callback) {
  const to = engineIndexToRc(engineMove.to);
  if (engineMove.promoted) {
    const piece = board[to.row][to.col];
    if (piece) piece.king = true;
  }
  if (aiSnapshotBoard) {
    board = aiSnapshotBoard;
    aiSnapshotBoard = null;
  }
  moveHistory.push(`Black: (${engineIndexToRc(engineMove.from).row},${engineIndexToRc(engineMove.from).col}) → (${to.row},${to.col})`);
  currentPlayer = 'red';
  isMyTurn = !gameEnded;
  selected = null;
  validMoves = [];
  renderBoard();
  renderMoveHistory();
  highlightLastMove();
  updateStatus();
  callback && callback();
}

function handleAiGameResult(result) {
  if (!result || result.result === 'ongoing') return false;
  if (result.result === 'draw') {
    showEndGameScreen('Draw!', countPieces('red') + countPieces('black'));
    return true;
  }
  const winner = result.winner === 1 ? 'red' : 'black';
  const message = winner === 'red' ? 'You win!' : 'AI wins!';
  showEndGameScreen(message, countPieces(winner));
  return true;
}

function handleAiWorkerMessage(event) {
  const message = event.data || {};
  console.log('[game.js] AI worker message:', message.type, message.best || '');

  if (message.type === 'error') {
    aiThinking = false;
    statusDiv.textContent = message.message || 'AI engine error';
    return;
  }

  if (message.type !== 'bestMove') return;

  aiThinking = false;
  aiSnapshotBoard = message.board || null;
  const result = message.gameResult || (message.best && message.best.gameResult);

  if (handleAiGameResult(result)) {
    if (aiSnapshotBoard) {
      board = aiSnapshotBoard;
      aiSnapshotBoard = null;
      renderBoard();
      renderMoveHistory();
    }
    isMyTurn = false;
    updateStatus();
    return;
  }

  if (!message.move) {
    statusDiv.textContent = 'AI has no move.';
    isMyTurn = true;
    updateStatus();
    return;
  }

  performEngineMove(message.move, () => {
    const finalResult = message.gameResult;
    if (handleAiGameResult(finalResult)) {
      isMyTurn = false;
      updateStatus();
      return;
    }
    isMyTurn = true;
    updateStatus();
  });
}

// Handle square click
function onSquareClick(e) {
  if (!isMyTurn || !gameStarted || gameEnded) return;
  const row = parseInt(e.currentTarget.dataset.row);
  const col = parseInt(e.currentTarget.dataset.col);
  const piece = board[row][col];

  console.log('[game.js] Square clicked:', { row, col, piece, myColor, currentPlayer, isMyTurn, gameStarted, gameEnded });

  // Only allow selecting your own color and only if it's your turn
  if (piece && piece.color === myColor && piece.color === currentPlayer) {
    selected = { row, col };
    validMoves = getValidMoves(row, col, hasAnyJumps(currentPlayer));
    console.log('[game.js] Selected piece, valid moves:', validMoves);
    renderBoard();
    highlightLastMove();
    return;
  }

  if (selected && validMoves.some(m => m.row === row && m.col === col)) {
    const move = validMoves.find(m => m.row === row && m.col === col);
    console.log('[game.js] Moving to valid square:', move);

    if (aiMode) {
      if (!aiHumanStart) aiHumanStart = { ...selected };
      lastMove = { from: { ...selected }, to: { row, col } };
      performAiHumanStep({ ...selected }, { row, col }, move);
    } else {
      isMyTurn = false;
      lastMove = { from: { ...selected }, to: { row, col } };
      performMoveWithAnimation(selected, { row, col }, move, () => {
        // Switch turns
        currentPlayer = currentPlayer === 'red' ? 'black' : 'red';
        renderBoard();
        highlightLastMove();
        updateStatus();
        checkGameOver();
      });
    }
    selected = null;
    validMoves = [];
    return;
  }

  selected = null;
  validMoves = [];
  renderBoard();
  highlightLastMove();
}

// Send move to server, let server update board and broadcast to both players
function sendMoveToServer(from, to, move) {
  console.log('[game.js] Sending move to server:', { from, to, move });

  const lastMove = { from, to };

  // Convert move to server format
  const serverMove = {
    from,
    to,
    jump: move.jump,
    jumped: move.jump ? move.jumped : null,
    promotion: false // Server will determine promotion
  };

  const nextPlayer = currentPlayer === 'red' ? 'black' : 'red';

  fetch(`${apiUrl}/move`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      room: currentRoom || roomCode,
      from,
      to,
      move: serverMove,
      lastMove,
      currentPlayer: nextPlayer,
      moveHistory
    })
  });

  // Show "sending..." state, will update when syncBoard arrives
  statusDiv.textContent = 'Sending move...';
}

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function isGameOver() {
  // Game over if the other player has no pieces or no moves
  const other = currentPlayer === 'red' ? 'black' : 'red';
  let hasPiece = false, hasMove = false;
  for (let row = 0; row < boardSize; row++) {
    for (let col = 0; col < boardSize; col++) {
      if (board[row][col] && board[row][col].color === other) {
        hasPiece = true;
        if (getValidMoves(row, col).length > 0) hasMove = true;
      }
    }
  }
  return !hasPiece || !hasMove;
}

function checkGameOver() {
  if (gameEnded) return;
  if (isGameOver()) {
    let winner = currentPlayer === 'red' ? 'Black' : 'Red';
    const winnerColor = winner.toLowerCase();
    const points = countPieces(winnerColor);
    showEndGameScreen(`${winner} wins!`, points);
    gameEnded = true;
    console.log('[game.js] Game over:', winner, 'wins');
  }
}

function countPieces(color) {
  let count = 0;
  for (let row = 0; row < boardSize; row++) {
    for (let col = 0; col < boardSize; col++) {
      if (board[row][col] && board[row][col].color === color) count++;
    }
  }
  return count;
}

function showEndGameScreen(message, points) {
  gameEnded = true;

  statusDiv.innerHTML = `
    <div style="font-size:1.5em;color:#ffd700;margin:18px 0 10px 0;">${message}</div>
    <div style="font-size:1.1em;color:#fff;">Your points: <b>${points}</b></div>
    <button id="leave-btn-final" style="margin-top:18px;padding:10px 28px;font-size:1em;background:#7a5c2e;color:#fff;border:none;border-radius:8px;cursor:pointer;">New Game</button>
  `;

  const leaveBtnFinal = document.getElementById('leave-btn-final');
  if (leaveBtnFinal) {
    leaveBtnFinal.onclick = () => {
      window.location.href = '/';
    };
  }

  console.log('[game.js] showEndGameScreen:', message, points);
}

// Print button (prints move history)
printBtn.onclick = () => {
  let movesHtml = '<h2>Checkers Move History</h2><ol>';
  moveHistory.forEach(m => {
    movesHtml += `<li>${m}</li>`;
  });
  movesHtml += '</ol>';
  const printWindow = window.open('', '', 'width=600,height=800');
  printWindow.document.write(`
    <html>
      <head>
        <title>Checkers Move History</title>
        <style>
          body { font-family: sans-serif; padding: 20px; }
          h2 { color: #a67c38; }
          ol { font-size: 1.1em; }
        </style>
      </head>
      <body>
        ${movesHtml}
      </body>
    </html>
  `);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
  printWindow.close();
};

function updateStatus() {
  if (gameEnded) return;
  if (!gameStarted) {
    statusDiv.textContent = "Share the URL above with your opponent to start playing";
    console.log('[game.js] Status: Share URL with opponent');
    return;
  }
  if (isMyTurn) {
    statusDiv.textContent = `Your turn (${myColor})`;
    console.log('[game.js] Status: Your turn', myColor);
  } else {
    statusDiv.textContent = `Opponent's turn (${currentPlayer})`;
    console.log('[game.js] Status: Opponent\'s turn', currentPlayer);
  }
}

// Start game locally (used when server stateless loses track)
function startGameLocally() {
  console.log('[game.js] Starting game locally');
  // Only assign if server didn't assign
  if (!myColor) {
    if (!myRole) {
      myRole = 'Player 1';
    }
    const isFirstPlayer = myRole === 'Player 1';
    myColor = isFirstPlayer ? 'black' : 'red';
    sessionStorage.setItem('myAssignedColor', myColor);
    sessionStorage.setItem('myRole', myRole);
  }
  currentPlayer = 'black';
  initBoard();
  moveHistory = [];
  gameStarted = true;
  isMyTurn = (myColor === currentPlayer);
  selected = null;
  validMoves = [];
  renderBoard();
  renderMoveHistory();
  updateStatus();
}

// Leave game if window/tab closed
window.addEventListener('beforeunload', () => {
  console.log('[game.js] beforeunload: leaving game');
  fetch(`${apiUrl}/left`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: currentRoom || roomCode, socketId: mySocketId })
  });
});

function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

// --- Chat box logic ---
if (chatForm && chatInput && chatMessages) {
  // Add feedback message on page load
  const feedbackDiv = document.createElement('div');
  feedbackDiv.style.padding = '8px';
  feedbackDiv.style.background = '#2a2a2a';
  feedbackDiv.style.borderRadius = '4px';
  feedbackDiv.style.marginBottom = '8px';
  feedbackDiv.style.fontSize = '0.9em';
  feedbackDiv.style.color = '#ffffff';
  feedbackDiv.style.border = '1px solid #444';
  feedbackDiv.innerHTML = 'Please send comments/feedback to: <a href="mailto:maurice13stu@gmail.com" style="color: #66b3ff; text-decoration: underline;">maurice13stu@gmail.com</a>';
  chatMessages.appendChild(feedbackDiv);

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const msg = chatInput.value.trim();
    if (msg) {
      // Use myRole if available, else fallback to "You"
      const senderLabel = myRole ? myRole : "You";
      appendChatMessage(senderLabel, msg);
      fetch(`${apiUrl}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: currentRoom || roomCode, sender: senderLabel, msg })
      });
      chatInput.value = '';
      console.log('[game.js] Chat message sent:', msg);
    }
  });

  function appendChatMessage(sender, msg) {
    const div = document.createElement('div');
    div.innerHTML = `<strong>${sender}:</strong> ${msg}`;
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }
}

// Initialize game if not coming from lobby
if (!startBoard) {
  console.log('[game.js] No startBoard in sessionStorage, calling initBoard');
  initBoard();
}

// Initialize Pusher room on page load
if (!startBoard) {
  initializeRoom();
}

// --- Video Chat Functionality (PeerJS) ---
let peer = null;
let localStream = null;
let currentCall = null;
let isVideoEnabled = true;
let isAudioEnabled = true;

// Video chat elements
const videoContainer = document.getElementById('video-container');
const localVideo = document.getElementById('local-video');
const remoteVideo = document.getElementById('remote-video');
const localPlaceholder = document.getElementById('local-placeholder');
const remotePlaceholder = document.getElementById('remote-placeholder');
const videoStatus = document.getElementById('video-status');
const startVideoBtn = document.getElementById('start-video-btn');
const toggleVideoBtn = document.getElementById('toggle-video-btn');
const toggleAudioBtn = document.getElementById('toggle-audio-btn');
const leaveVideoBtn = document.getElementById('leave-video-btn');

// Get peer ID from URL or generate new one
const urlParams = new URLSearchParams(window.location.search);
const remotePeerId = urlParams.get('peer');

// Initialize video chat button event listeners
function initializeVideoChatButtons() {
  startVideoBtn.addEventListener('click', startVideoChat);
  toggleVideoBtn.addEventListener('click', toggleVideo);
  toggleAudioBtn.addEventListener('click', toggleAudio);
  leaveVideoBtn.addEventListener('click', stopVideoChat);
}

// Start video chat with PeerJS
async function startVideoChat() {
  console.log('[game.js] Starting video chat with PeerJS');
  
  try {
    // Initialize PeerJS
    peer = new Peer();
    
    peer.on('open', (id) => {
      console.log('[game.js] My peer ID:', id);
      videoStatus.textContent = 'Video chat ready - share your URL with opponent';
      
      // Update URL with peer ID
      const currentUrl = new URL(window.location.href);
      currentUrl.searchParams.set('peer', id);
      window.history.replaceState({}, '', currentUrl);
      
      // Update join URL display
      const joinUrlDiv = document.getElementById('join-url');
      if (joinUrlDiv) {
        joinUrlDiv.textContent = currentUrl.href;
      }
      
      // Show control buttons
      startVideoBtn.style.display = 'none';
      toggleVideoBtn.style.display = 'inline-block';
      toggleAudioBtn.style.display = 'inline-block';
      leaveVideoBtn.style.display = 'inline-block';
      
      // If remote peer ID in URL, connect to them
      if (remotePeerId && remotePeerId !== id) {
        connectToPeer(remotePeerId);
      }
    });
    
    peer.on('call', (call) => {
      console.log('[game.js] Incoming call from:', call.peer);
      answerCall(call);
    });
    
    peer.on('error', (err) => {
      console.error('[game.js] PeerJS error:', err);
      videoStatus.textContent = 'Video chat error: ' + err.type;
    });
    
    // Get local media stream
    localStream = await navigator.mediaDevices.getUserMedia({
      video: { width: 320, height: 240 },
      audio: true
    });
    
    localVideo.srcObject = localStream;
    localVideo.play();
    
    hideLocalPlaceholder();
    showRemotePlaceholder();
    
  } catch (error) {
    console.error('[game.js] Failed to start video chat:', error);
    videoStatus.textContent = 'Failed to start video chat: ' + error.message;
    if (peer) {
      peer.destroy();
      peer = null;
    }
  }
}

// Connect to remote peer
function connectToPeer(peerId) {
  console.log('[game.js] Connecting to peer:', peerId);
  videoStatus.textContent = 'Connecting to opponent...';
  
  const call = peer.call(peerId, localStream);
  
  call.on('stream', (remoteStream) => {
    console.log('[game.js] Received remote stream');
    remoteVideo.srcObject = remoteStream;
    remoteVideo.play();
    hideRemotePlaceholder();
    videoStatus.textContent = 'Video chat connected!';
  });
  
  call.on('close', () => {
    console.log('[game.js] Call ended');
    videoStatus.textContent = 'Opponent disconnected';
    showRemotePlaceholder();
  });
  
  currentCall = call;
}

// Answer incoming call
function answerCall(call) {
  videoStatus.textContent = 'Incoming call...';
  
  call.answer(localStream);
  
  call.on('stream', (remoteStream) => {
    console.log('[game.js] Call answered, received stream');
    remoteVideo.srcObject = remoteStream;
    remoteVideo.play();
    hideRemotePlaceholder();
    videoStatus.textContent = 'Video chat connected!';
  });
  
  call.on('close', () => {
    console.log('[game.js] Call ended');
    videoStatus.textContent = 'Opponent disconnected';
    showRemotePlaceholder();
  });
  
  currentCall = call;
}

// Stop video chat
function stopVideoChat() {
  console.log('[game.js] Stopping video chat');
  
  if (currentCall) {
    currentCall.close();
    currentCall = null;
  }
  
  if (peer) {
    peer.destroy();
    peer = null;
  }
  
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  
  if (localVideo.srcObject) {
    localVideo.srcObject = null;
  }
  
  if (remoteVideo.srcObject) {
    remoteVideo.srcObject = null;
  }
  
  // Update UI
  startVideoBtn.style.display = 'inline-block';
  toggleVideoBtn.style.display = 'none';
  toggleAudioBtn.style.display = 'none';
  leaveVideoBtn.style.display = 'none';
  videoStatus.textContent = 'Click Start to begin video chat';
  
  showLocalPlaceholder();
  showRemotePlaceholder();
}

// Toggle video
function toggleVideo() {
  if (!localStream) return;
  
  const videoTrack = localStream.getVideoTracks()[0];
  if (videoTrack) {
    isVideoEnabled = !isVideoEnabled;
    videoTrack.enabled = isVideoEnabled;
    
    toggleVideoBtn.textContent = isVideoEnabled ? '🔴' : '📹';
    toggleVideoBtn.title = isVideoEnabled ? 'Turn off camera' : 'Turn on camera';
    
    if (isVideoEnabled) {
      toggleVideoBtn.classList.remove('muted');
      hideLocalPlaceholder();
    } else {
      toggleVideoBtn.classList.add('muted');
      showLocalPlaceholder();
    }
  }
}

// Toggle audio
function toggleAudio() {
  if (!localStream) return;
  
  const audioTrack = localStream.getAudioTracks()[0];
  if (audioTrack) {
    isAudioEnabled = !isAudioEnabled;
    audioTrack.enabled = isAudioEnabled;
    
    toggleAudioBtn.textContent = isAudioEnabled ? '🔊' : '🔇';
    toggleAudioBtn.title = isAudioEnabled ? 'Mute microphone' : 'Unmute microphone';
    
    if (isAudioEnabled) {
      toggleAudioBtn.classList.remove('muted');
    } else {
      toggleAudioBtn.classList.add('muted');
    }
  }
}

// Leave video chat
function leaveVideoChat() {
  stopVideoChat();
}

function showLocalPlaceholder() {
  localPlaceholder.style.display = 'flex';
  localVideo.style.display = 'none';
}

function hideLocalPlaceholder() {
  localPlaceholder.style.display = 'none';
  localVideo.style.display = 'block';
}

function showRemotePlaceholder() {
  remotePlaceholder.style.display = 'flex';
  remoteVideo.style.display = 'none';
}

function hideRemotePlaceholder() {
  remotePlaceholder.style.display = 'none';
  remoteVideo.style.display = 'block';
}

// Initialize video chat buttons when page loads
document.addEventListener('DOMContentLoaded', () => {
  initializeVideoChatButtons();
});
