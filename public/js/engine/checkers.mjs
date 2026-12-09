// American checkers / English draughts rules engine.
// Piece encoding: 0 empty, 1 red man, 2 red king, -1 black man, -2 black king.
// Squares are row-major indices 0..63. Only dark squares ((row + col) % 2 === 1) are playable.

export const RED = 1;
export const BLACK = -1;
export const MAN = 1;
export const KING = 2;
export const BOARD_SIZE = 8;
export const SQUARE_COUNT = 64;

const ROW = (index) => index >> 3;
const COL = (index) => index & 7;
const INDEX = (row, col) => row * BOARD_SIZE + col;
const inBounds = (row, col) => row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
const isDark = (row, col) => ((row + col) & 1) === 1;
const sign = (value) => (value > 0 ? 1 : value < 0 ? -1 : 0);
const abs = Math.abs;

function promotionRow(color) {
  return color === RED ? 0 : BOARD_SIZE - 1;
}

function crownPiece(piece) {
  return piece > 0 ? KING : -KING;
}

function isMan(piece) {
  return abs(piece) === MAN;
}

function isKing(piece) {
  return abs(piece) === KING;
}

function dirsFor(piece) {
  const color = piece > 0 ? RED : BLACK;
  const forward = color === RED ? -1 : 1;
  const dirs = [];

  if (isKing(piece)) {
    dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
  } else {
    dirs.push([forward, -1], [forward, 1]);
  }

  return dirs;
}

// Deterministic Zobrist keys so hashes are stable across sessions/workers.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0);
  };
}

const rand = mulberry32(0x9e3779b9);
const ZOBRIST_PIECE = Array.from({ length: SQUARE_COUNT }, () =>
  Array.from({ length: 5 }, () => BigInt(rand()) | (BigInt(rand()) << 32n))
);
const ZOBRIST_TURN = [BigInt(rand()) | (BigInt(rand()) << 32n), BigInt(rand()) | (BigInt(rand()) << 32n)];

function pieceSlot(piece) {
  return piece + 2; // -2 -> 0, -1 -> 1, 0 -> 2, 1 -> 3, 2 -> 4
}

function computeHash(state) {
  let hash = 0n;
  for (let i = 0; i < SQUARE_COUNT; i++) {
    const piece = state.board[i];
    if (piece !== 0) {
      hash ^= ZOBRIST_PIECE[i][pieceSlot(piece)];
    }
  }
  hash ^= ZOBRIST_TURN[state.turn === RED ? 0 : 1];
  return hash;
}

function incrementPositionCount(state, key) {
  state.positionCounts.set(key, (state.positionCounts.get(key) || 0) + 1);
}

function decrementPositionCount(state, key) {
  const count = state.positionCounts.get(key) || 0;
  if (count <= 1) {
    state.positionCounts.delete(key);
  } else {
    state.positionCounts.set(key, count - 1);
  }
}

export function createInitialState() {
  const board = new Int8Array(SQUARE_COUNT);

  for (let row = 0; row < BOARD_SIZE; row++) {
    for (let col = 0; col < BOARD_SIZE; col++) {
      if (!isDark(row, col)) continue;
      const index = INDEX(row, col);
      if (row < 3) board[index] = -MAN; // black
      else if (row > 4) board[index] = MAN; // red
    }
  }

  const state = {
    board,
    turn: RED,
    quietPlies: 0,
    hash: 0n,
    moveCount: 0,
    positionCounts: new Map(),
    undoStack: []
  };

  state.hash = computeHash(state);
  incrementPositionCount(state, state.hash);
  return state;
}

export function cloneState(state) {
  return {
    board: state.board.slice(),
    turn: state.turn,
    quietPlies: state.quietPlies,
    hash: state.hash,
    moveCount: state.moveCount,
    positionCounts: new Map(state.positionCounts),
    undoStack: []
  };
}

function pushCaptureMove(moves, { start, startPiece, to, steps, captures, capturedPieces, promoted }) {
  moves.push({
    from: start,
    to,
    piece: startPiece,
    finalPiece: promoted ? crownPiece(startPiece) : startPiece,
    isCapture: true,
    promoted,
    captures: captures.slice(),
    capturedPieces: capturedPieces.slice(),
    steps: steps.slice()
  });
}

function collectCapturePaths(work, start, startPiece, current, steps, captures, capturedPieces, moves) {
  const color = startPiece > 0 ? RED : BLACK;
  let extended = false;

  for (const [dr, dc] of dirsFor(startPiece)) {
    const midRow = ROW(current) + dr;
    const midCol = COL(current) + dc;
    const landRow = ROW(current) + dr * 2;
    const landCol = COL(current) + dc * 2;

    if (!inBounds(landRow, landCol) || !isDark(landRow, landCol)) continue;
    if (!inBounds(midRow, midCol)) continue;

    const mid = INDEX(midRow, midCol);
    const land = INDEX(landRow, landCol);
    const enemy = work[mid];

    if (enemy === 0 || sign(enemy) === color || work[land] !== 0) continue;

    extended = true;
    const nextSteps = steps.concat({ from: current, to: land, jumped: mid });
    const nextCaptures = captures.concat(mid);
    const nextCapturedPieces = capturedPieces.concat(enemy);
    const promoted = isMan(startPiece) && landRow === promotionRow(color);

    work[current] = 0;
    work[mid] = 0;
    work[land] = startPiece;

    if (promoted) {
      // American checkers: reaching the king row during a jump crowns the piece
      // and immediately ends the turn, even if further jumps exist.
      pushCaptureMove(moves, {
        start,
        startPiece,
        to: land,
        steps: nextSteps,
        captures: nextCaptures,
        capturedPieces: nextCapturedPieces,
        promoted: true
      });
    } else {
      collectCapturePaths(work, start, startPiece, land, nextSteps, nextCaptures, nextCapturedPieces, moves);
    }

    work[land] = 0;
    work[mid] = enemy;
    work[current] = startPiece;
  }

  if (!extended && captures.length > 0) {
    pushCaptureMove(moves, {
      start,
      startPiece,
      to: current,
      steps,
      captures,
      capturedPieces,
      promoted: false
    });
  }
}

function generateCaptureMoves(state, moves) {
  for (let square = 0; square < SQUARE_COUNT; square++) {
    const piece = state.board[square];
    if (piece === 0 || sign(piece) !== state.turn) continue;

    const work = state.board.slice();
    collectCapturePaths(work, square, piece, square, [], [], [], moves);
  }
}

function generateQuietMoves(state, moves) {
  for (let square = 0; square < SQUARE_COUNT; square++) {
    const piece = state.board[square];
    if (piece === 0 || sign(piece) !== state.turn) continue;

    for (const [dr, dc] of dirsFor(piece)) {
      const row = ROW(square) + dr;
      const col = COL(square) + dc;
      if (!inBounds(row, col) || !isDark(row, col)) continue;

      const to = INDEX(row, col);
      if (state.board[to] !== 0) continue;

      const promoted = isMan(piece) && row === promotionRow(piece > 0 ? RED : BLACK);
      moves.push({
        from: square,
        to,
        piece,
        finalPiece: promoted ? crownPiece(piece) : piece,
        isCapture: false,
        promoted,
        captures: [],
        capturedPieces: [],
        steps: [{ from: square, to, jumped: null }]
      });
    }
  }
}

export function generateLegalMoves(state) {
  const moves = [];
  generateCaptureMoves(state, moves);
  if (moves.length > 0) return moves;
  generateQuietMoves(state, moves);
  return moves;
}

export function makeMove(state, move) {
  const undo = {
    from: move.from,
    to: move.to,
    piece: move.piece,
    finalPiece: move.finalPiece,
    captures: move.captures,
    capturedPieces: move.capturedPieces,
    turn: state.turn,
    quietPlies: state.quietPlies,
    hash: state.hash
  };

  let hash = state.hash;
  hash ^= ZOBRIST_PIECE[move.from][pieceSlot(move.piece)];
  hash ^= ZOBRIST_PIECE[move.to][pieceSlot(move.finalPiece)];
  for (let i = 0; i < move.captures.length; i++) {
    hash ^= ZOBRIST_PIECE[move.captures[i]][pieceSlot(move.capturedPieces[i])];
  }
  hash ^= ZOBRIST_TURN[state.turn === RED ? 0 : 1];
  hash ^= ZOBRIST_TURN[state.turn === RED ? 1 : 0];

  state.board[move.from] = 0;
  for (let i = 0; i < move.captures.length; i++) {
    state.board[move.captures[i]] = 0;
  }
  state.board[move.to] = move.finalPiece;

  if (move.isCapture || isMan(move.piece)) {
    state.quietPlies = 0;
  } else {
    state.quietPlies += 1;
  }

  state.turn = -state.turn;
  state.hash = hash;
  state.moveCount += 1;
  incrementPositionCount(state, state.hash);
  state.undoStack.push(undo);

  return undo;
}

export function unmakeMove(state) {
  const undo = state.undoStack.pop();
  if (!undo) return;

  decrementPositionCount(state, state.hash);

  state.board[undo.to] = 0;
  for (let i = 0; i < undo.captures.length; i++) {
    state.board[undo.captures[i]] = undo.capturedPieces[i];
  }
  state.board[undo.from] = undo.piece;

  state.turn = undo.turn;
  state.quietPlies = undo.quietPlies;
  state.hash = undo.hash;
  state.moveCount -= 1;
}

export function applyMove(state, move) {
  return makeMove(state, move);
}

export function getGameResult(state) {
  if ((state.positionCounts.get(state.hash) || 0) >= 3) {
    return { result: 'draw', winner: null };
  }
  if (state.quietPlies >= 80) {
    return { result: 'draw', winner: null };
  }

  const moves = generateLegalMoves(state);
  if (moves.length === 0) {
    const winner = state.turn === RED ? BLACK : RED;
    return { result: winner === RED ? 'red' : 'black', winner };
  }

  return { result: 'ongoing', winner: null };
}

export function perft(state, depth) {
  if (depth === 0) return 1;

  const moves = generateLegalMoves(state);
  let nodes = 0;
  for (const move of moves) {
    makeMove(state, move);
    nodes += perft(state, depth - 1);
    unmakeMove(state);
  }
  return nodes;
}

export function stateToUiBoard(state) {
  const ui = [];
  for (let row = 0; row < BOARD_SIZE; row++) {
    const rowArr = [];
    for (let col = 0; col < BOARD_SIZE; col++) {
      const piece = state.board[INDEX(row, col)];
      if (piece === 0) rowArr.push(null);
      else rowArr.push({ color: piece > 0 ? 'red' : 'black', king: isKing(piece) });
    }
    ui.push(rowArr);
  }
  return ui;
}

export function uiBoardToState(uiBoard, turn = RED) {
  const state = createInitialState();
  state.board.fill(0);
  for (let row = 0; row < BOARD_SIZE; row++) {
    for (let col = 0; col < BOARD_SIZE; col++) {
      const cell = uiBoard[row][col];
      if (!cell) continue;
      state.board[INDEX(row, col)] = cell.color === 'red'
        ? (cell.king ? KING : MAN)
        : (cell.king ? -KING : -MAN);
    }
  }
  state.turn = turn;
  state.hash = computeHash(state);
  state.positionCounts = new Map([[state.hash, 1]]);
  state.undoStack = [];
  state.quietPlies = 0;
  state.moveCount = 0;
  return state;
}
