import { generateLegalMoves, RED, BLACK, MAN, KING, BOARD_SIZE, SQUARE_COUNT } from './checkers.mjs';

const MAN_VALUE = 100;
const KING_VALUE = 180;

function rowOf(index) {
  return index >> 3;
}

function colOf(index) {
  return index & 7;
}

// Temporary bootstrap evaluator. It is intentionally simple; the search layer is
// the source of tactical strength, and this function is designed to be replaced
// by a learned/tablebase evaluator later.
export function evaluate(state) {
  let score = 0;
  const mover = state.turn;

  for (let square = 0; square < SQUARE_COUNT; square++) {
    const piece = state.board[square];
    if (piece === 0) continue;

    const color = piece > 0 ? RED : BLACK;
    const isMoverPiece = color === mover;
    const row = rowOf(square);
    const col = colOf(square);
    const king = Math.abs(piece) === KING;

    let value = king ? KING_VALUE : MAN_VALUE;

    if (!king) {
      const advance = color === RED ? BOARD_SIZE - 1 - row : row;
      value += advance * 3;
      if (col >= 2 && col <= 5) value += 4;
      if (col === 0 || col === BOARD_SIZE - 1) value -= 5;
      if ((color === RED && row <= 1) || (color === BLACK && row >= 6)) value += 8;
    } else {
      if (col >= 2 && col <= 5) value += 3;
      if (row >= 2 && row <= 5) value += 2;
    }

    score += isMoverPiece ? value : -value;
  }

  const moverMoves = generateLegalMoves(state).length;
  const child = { ...state, turn: -state.turn };
  // generateLegalMoves only reads board/turn; avoid mutating the real state.
  const opponentMoves = generateLegalMoves(child).length;
  score += (moverMoves - opponentMoves) * 2;

  return score;
}
