import { productPriceHoldCommitNote } from './formCommitSummary';

describe('productPriceHoldCommitNote stress', () => {
  test('two hundred hold and rewrite notes stay correct', () => {
    for (let i = 0; i < 200; i += 1) {
      const holdOn = i % 2 === 0;
      const note = productPriceHoldCommitNote({
        isEdit: true,
        holdOldPrice: holdOn,
        stockQuantity: 9,
        nextPrice: String(120 + i),
        livePrice: '100',
        nextCost: String(50 + i),
        liveCost: '40',
      });
      if (holdOn) {
        expect(note).toMatch(/until they finish/);
      } else {
        expect(note).toMatch(/every remaining piece/);
      }
    }
  });
});
