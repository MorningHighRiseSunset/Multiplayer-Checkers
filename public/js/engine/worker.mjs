import {
  createInitialState,
  generateLegalMoves,
  makeMove,
  getGameResult,
  stateToUiBoard,
  uiBoardToState,
  RED,
  BLACK
} from './checkers.mjs';
import { findBestMove } from './search.mjs';

let state = createInitialState();

function moveMatches(a, b) {
  return a && b &&
    a.from === b.from &&
    a.to === b.to &&
    a.isCapture === b.isCapture &&
    a.captures.length === b.captures.length &&
    a.captures.every((value, index) => value === b.captures[index]);
}

function findLegalMove(move) {
  const legalMoves = generateLegalMoves(state);
  return legalMoves.find((candidate) => moveMatches(candidate, move)) || null;
}

function snapshot() {
  return {
    board: stateToUiBoard(state),
    turn: state.turn,
    legalMoves: generateLegalMoves(state),
    gameResult: getGameResult(state)
  };
}

self.onmessage = (event) => {
  const message = event.data || {};

  if (message.type === 'init') {
    state = createInitialState();
    self.postMessage({ type: 'ready', ...snapshot() });
    return;
  }

  if (message.type === 'reset') {
    state = createInitialState();
    self.postMessage({ type: 'ready', ...snapshot() });
    return;
  }

  if (message.type === 'applyMove') {
    const legalMove = findLegalMove(message.move);
    if (!legalMove) {
      self.postMessage({ type: 'error', message: 'Illegal move rejected by engine' });
      return;
    }

    makeMove(state, legalMove);
    self.postMessage({ type: 'applied', move: legalMove, ...snapshot() });
    return;
  }

  if (message.type === 'setPosition') {
    state = uiBoardToState(message.board, message.turn === 'black' ? BLACK : RED);
    self.postMessage({ type: 'ready', ...snapshot() });
    return;
  }

  if (message.type === 'aiTurn' || message.type === 'findBestMove') {
    if (message.type === 'aiTurn') {
      state = uiBoardToState(message.board, message.turn === 'black' ? BLACK : RED);
    }

    if (state.turn !== BLACK) {
      self.postMessage({ type: 'error', message: 'AI can only move on black turn' });
      return;
    }

    const best = findBestMove(state, message.timeMs || 1000);
    if (!best || !best.move) {
      self.postMessage({ type: 'bestMove', ...snapshot(), best });
      return;
    }

    makeMove(state, best.move);
    self.postMessage({ type: 'bestMove', move: best.move, ...snapshot(), best });
    return;
  }

  self.postMessage({ type: 'error', message: `Unknown worker message: ${message.type}` });
};
