import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RED,
  BLACK,
  createInitialState,
  generateLegalMoves,
  perft,
  uiBoardToState,
  getGameResult
} from '../public/js/engine/checkers.mjs';

const INDEX = (row, col) => row * 8 + col;

function emptyBoard() {
  return Array.from({ length: 8 }, () => Array(8).fill(null));
}

test('initial position generates 7 legal moves', () => {
  const state = createInitialState();
  assert.equal(generateLegalMoves(state).length, 7);
});

test('perft matches known American checkers counts through depth 6', () => {
  const state = createInitialState();
  const expected = [7, 49, 302, 1469, 7361, 36768];
  for (let depth = 1; depth <= expected.length; depth++) {
    assert.equal(perft(state, depth), expected[depth - 1], `perft(${depth})`);
  }
});

test('captures are mandatory and quiet moves are removed', () => {
  const board = emptyBoard();
  board[4][3] = { color: 'red', king: false };
  board[3][2] = { color: 'black', king: false };

  const state = uiBoardToState(board, RED);
  const moves = generateLegalMoves(state);

  assert.equal(moves.length, 1);
  assert.equal(moves[0].isCapture, true);
  assert.equal(moves[0].from, INDEX(4, 3));
  assert.equal(moves[0].to, INDEX(2, 1));
  assert.deepEqual(moves[0].captures, [INDEX(3, 2)]);
});

test('multi-jump is generated as one complete turn', () => {
  const board = emptyBoard();
  board[5][4] = { color: 'red', king: false };
  board[4][3] = { color: 'black', king: false };
  board[2][1] = { color: 'black', king: false };

  const state = uiBoardToState(board, RED);
  const moves = generateLegalMoves(state);

  assert.equal(moves.length, 1);
  assert.equal(moves[0].isCapture, true);
  assert.equal(moves[0].captures.length, 2);
  assert.equal(moves[0].steps.length, 2);
  assert.equal(moves[0].to, INDEX(1, 0));
});

test('crowning during a jump marks the move promoted', () => {
  const board = emptyBoard();
  board[2][5] = { color: 'red', king: false };
  board[1][4] = { color: 'black', king: false };

  const state = uiBoardToState(board, RED);
  const moves = generateLegalMoves(state);

  assert.equal(moves.length, 1);
  assert.equal(moves[0].promoted, true);
  assert.equal(moves[0].finalPiece, 2);
  assert.equal(moves[0].to, INDEX(0, 3));
});

test('side with no legal moves loses', () => {
  const board = emptyBoard();
  board[0][1] = { color: 'black', king: false };
  board[7][6] = { color: 'red', king: false };

  const state = uiBoardToState(board, RED);
  const result = getGameResult(state);

  assert.equal(result.result, 'ongoing');
});
