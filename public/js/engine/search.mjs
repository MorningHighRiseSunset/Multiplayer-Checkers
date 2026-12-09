import { generateLegalMoves, makeMove, unmakeMove, getGameResult } from './checkers.mjs';
import { evaluate } from './evaluate.mjs';

const MATE_SCORE = 100000;
const MATE_BOUND = 1000;
const INFINITY = 1000000;
const MAX_DEPTH = 64;
const MAX_QDEPTH = 10;
const TT_EXACT = 0;
const TT_LOWER = 1;
const TT_UPPER = 2;

let nodes = 0;
let startTime = 0;
let timeLimit = 0;
let aborted = false;
let transpositionTable = new Map();
let killers = [];
let history = new Int32Array(4096);
let rootBestMove = null;

function ttKey(state) {
  return state.hash * 256n + BigInt(Math.min(state.quietPlies, 255));
}

function isDrawState(state) {
  return (state.positionCounts.get(state.hash) || 0) >= 3 || state.quietPlies >= 80;
}

function isMateScore(score) {
  return Math.abs(score) > MATE_SCORE - MATE_BOUND;
}

function checkTime() {
  if ((nodes & 2047) === 0 && Date.now() - startTime > timeLimit) {
    aborted = true;
  }
}

function moveSignature(move) {
  return `${move.from},${move.to},${move.isCapture ? 1 : 0},${move.captures.join('.')}`;
}

function sameMove(a, b) {
  return a && b && moveSignature(a) === moveSignature(b);
}

function isKiller(move, ply) {
  const pair = killers[ply];
  return pair && ((pair[0] && pair[0].from === move.from && pair[0].to === move.to) ||
    (pair[1] && pair[1].from === move.from && pair[1].to === move.to));
}

function moveOrderScore(move, ply, ttMove) {
  if (sameMove(move, ttMove)) return Number.MAX_SAFE_INTEGER;
  if (move.isCapture) {
    return 1_000_000 + move.captures.length * 1000 + (move.promoted ? 500 : 0);
  }
  let score = 0;
  if (isKiller(move, ply)) score += 500_000;
  score += history[move.from * 64 + move.to];
  return score;
}

function orderMoves(moves, ttMove, ply) {
  moves.sort((a, b) => moveOrderScore(b, ply, ttMove) - moveOrderScore(a, ply, ttMove));
}

function recordCutoff(move, ply, depth) {
  if (move.isCapture) return;

  const index = move.from * 64 + move.to;
  history[index] = Math.min(history[index] + depth * depth, 1_000_000);

  const pair = killers[ply] || (killers[ply] = [null, null]);
  const key = { from: move.from, to: move.to };
  if (!pair[0] || pair[0].from !== key.from || pair[0].to !== key.to) {
    pair[1] = pair[0];
    pair[0] = key;
  }
}

function quiescence(state, alpha, beta, ply, qDepth) {
  nodes++;
  checkTime();
  if (aborted) return 0;
  if (isDrawState(state)) return 0;

  const standPat = evaluate(state);
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;

  if (qDepth <= 0) return standPat;

  const moves = generateLegalMoves(state).filter((move) => move.isCapture);
  if (moves.length === 0) return standPat;

  orderMoves(moves, null, ply);

  let best = standPat;
  for (const move of moves) {
    makeMove(state, move);
    const score = -quiescence(state, -beta, -alpha, ply + 1, qDepth - 1);
    unmakeMove(state);

    if (aborted) return 0;
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }

  return best;
}

function negamax(state, depth, alpha, beta, ply) {
  nodes++;
  checkTime();
  if (aborted) return 0;
  if (isDrawState(state)) return 0;

  if (depth === 0) {
    return quiescence(state, alpha, beta, ply, MAX_QDEPTH);
  }

  const key = ttKey(state);
  const entry = transpositionTable.get(key);
  const ttMove = entry ? entry.bestMove : null;
  const originalAlpha = alpha;
  const originalBeta = beta;

  if (entry && entry.depth >= depth) {
    if (entry.flag === TT_EXACT) return entry.score;
    if (entry.flag === TT_LOWER) alpha = Math.max(alpha, entry.score);
    else beta = Math.min(beta, entry.score);
    if (alpha >= beta) return entry.score;
  }

  const moves = generateLegalMoves(state);
  if (moves.length === 0) {
    return -(MATE_SCORE - ply);
  }

  orderMoves(moves, ttMove, ply);

  let bestScore = -INFINITY;
  let bestMove = moves[0];
  let bestIndex = -1;

  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    makeMove(state, move);
    const score = -negamax(state, depth - 1, -beta, -alpha, ply + 1);
    unmakeMove(state);

    if (aborted) return 0;

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
      bestIndex = i;
    }
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      recordCutoff(move, ply, depth);
      break;
    }
  }

  if (!aborted && !isMateScore(bestScore) && transpositionTable.size < 500000) {
    let flag = TT_EXACT;
    if (bestScore <= originalAlpha) flag = TT_UPPER;
    else if (bestScore >= originalBeta) flag = TT_LOWER;

    transpositionTable.set(key, {
      depth,
      score: bestScore,
      flag,
      bestMove
    });
  }

  return bestScore;
}

function searchRoot(state, depth) {
  const moves = generateLegalMoves(state);
  if (moves.length === 0) return { move: null, score: -(MATE_SCORE), completed: true };

  orderMoves(moves, rootBestMove, 0);

  let alpha = -INFINITY;
  const beta = INFINITY;
  let bestScore = -INFINITY;
  let bestMove = moves[0];

  for (const move of moves) {
    makeMove(state, move);
    const score = -negamax(state, depth - 1, -beta, -alpha, 1);
    unmakeMove(state);

    if (aborted) return { move: bestMove, score: bestScore, completed: false };

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    if (score > alpha) alpha = score;
  }

  return { move: bestMove, score: bestScore, completed: true };
}

export function findBestMove(state, timeMs = 1000) {
  nodes = 0;
  startTime = Date.now();
  timeLimit = timeMs;
  aborted = false;
  transpositionTable = new Map();
  killers = [];
  history = new Int32Array(4096);
  rootBestMove = null;

  const legalMoves = generateLegalMoves(state);
  if (legalMoves.length === 0) return null;

  const result = getGameResult(state);
  if (result.result !== 'ongoing') {
    return { move: null, score: 0, depth: 0, nodes: 0, timeMs: 0, gameResult: result };
  }

  let bestMove = legalMoves[0];
  let bestScore = 0;
  let completedDepth = 0;

  for (let depth = 1; depth <= MAX_DEPTH; depth++) {
    const iteration = searchRoot(state, depth);

    if (iteration.completed) {
      bestMove = iteration.move;
      bestScore = iteration.score;
      completedDepth = depth;
      rootBestMove = bestMove;

      if (isMateScore(bestScore)) break;
      if (Date.now() - startTime >= timeLimit) break;
    } else {
      break;
    }
  }

  const elapsed = Date.now() - startTime;
  return {
    move: bestMove,
    score: bestScore,
    depth: completedDepth,
    nodes,
    nodesPerSecond: elapsed > 0 ? Math.round(nodes / (elapsed / 1000)) : nodes,
    timeMs: elapsed,
    gameResult: getGameResult(state)
  };
}
