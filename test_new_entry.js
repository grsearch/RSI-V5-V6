/**
 * 测试新入场逻辑(跌幅 + RSI<13 三根窗口,无量能,无 intra)
 *
 * 场景:
 *   D1: T0 跌 12% + RSI=10 → 立即买入(T0 触发)
 *   D2: T0 跌 12% + RSI=15 → T0 不买; T+1 RSI=11 → 买入(T+1 触发)
 *   D3: T0 跌 12% + T+1 RSI=15 + T+2 RSI=12 → 买入(T+2 触发)
 *   D4: T0 跌 12% + T+1/T+2/T+3 都 RSI 高 → 不买(窗口过期)
 *   D5: T0 跌 8%(< 10%) → 完全不触发
 *   D6: T0 跌 12% RSI=10 → 触发后,T+1 又跌 12% → 不应再触发(已在持仓)
 *   D7: T0 跌 12% 后第 5 根又跌 12% → 第 5 根成为新 crashCandle
 *   D8: 边界:跌幅刚好 10% → 触发
 *   D9: low > open(K 线收阳) → 完全不触发
 */
const { CandleAggregator, IndicatorEngine } = require('./src/data/IndicatorEngine');
const WickReversalSignal = require('./src/strategies/WickReversalSignal');

const TEST_CFG = {
  rsiPeriod: 7,
  rsiBuyThreshold: 13,
  dropPctThreshold: 0.10,
  dropRsiWindowBars: 2,
  rsiSellCrossDown: 70, rsiSellHard: 80,
  stopLossPct: -0.08, maxHoldMinutes: 15,
  cooldownAfterExitSec: 60, maxDailyTradesPerToken: 5,
  minTokenAgeMinutes: 30,
};

function makeSignal() {
  const agg = new CandleAggregator(60);
  const ind = new IndicatorEngine(agg, { rsiPeriod: 7 });
  const signal = new WickReversalSignal({
    tokenMeta: {
      address: 'TestToken1111111111111111111111111111111111',
      symbol: 'TEST',
      listedAt: Date.now() - 86400_000,
    },
    candleAggregator: agg, indicatorEngine: ind, config: TEST_CFG,
  });
  signal.start();
  return { signal, agg, ind };
}

function feedCandle(signal, agg, ind, { ts, open, high, low, close }) {
  // 直接 push 到 completedCandles + 喂 RSI + emit candle:closed
  const candle = { ts, open, high, low, close, volume: 0, ticks: 1 };
  agg.completedCandles.push(candle);
  ind.rsi.update(close);
  agg.emit('candle:closed', candle);
}

let passed = 0, failed = 0;
function test(label, expected, action) {
  const { signal, agg, ind } = makeSignal();
  const events = [];
  signal.on('BUY', e => events.push(e));

  action({ signal, agg, ind });

  if (expected === null) {
    if (events.length === 0) {
      console.log(`  ✓ ${label}`);
      passed++;
    } else {
      console.log(`  ✗ ${label} (期望不入场,实际: ${events[0].reason})`);
      failed++;
    }
  } else {
    if (events.length > 0) {
      console.log(`  ✓ ${label} (入场: ${events[0].reason})`);
      passed++;
    } else {
      console.log(`  ✗ ${label} (期望入场,但没触发)`);
      failed++;
    }
  }
}

console.log('========================================');
console.log(' 跌幅+RSI 入场逻辑测试(dropPct≥10%, RSI<13, 窗口 3 根)');
console.log('========================================');

// D1: T0 跌 12% + 该根 RSI=10
test('D1: T0 跌 12% RSI=10 → T0 触发', 'BUY', ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;  // 真实时间,10 分钟前
  ind.getRSI = () => 10;
  ind.getPrevRSI = () => 30;
  signal._onCandleClose({
    ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0,
  });
});

// D2: T0 跌 12% RSI=15(高);T+1 RSI=11
test('D2: T0 RSI=15 不买;T+1 RSI=11 → 触发', 'BUY', ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 15;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0 });
  ind.getRSI = () => 11;
  signal._onCandleClose({ ts: t0+60, open: 0.90, high: 0.92, low: 0.89, close: 0.91, volume: 0 });
});

// D3: T+2 触发
test('D3: T+1 RSI=15;T+2 RSI=12 → T+2 触发', 'BUY', ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 20;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0 });
  ind.getRSI = () => 15;
  signal._onCandleClose({ ts: t0+60, open: 0.90, high: 0.92, low: 0.89, close: 0.91, volume: 0 });
  ind.getRSI = () => 12;
  signal._onCandleClose({ ts: t0+120, open: 0.91, high: 0.92, low: 0.90, close: 0.91, volume: 0 });
});

// D4: 窗口过期不买
test('D4: T+3 才 RSI<13 → 窗口过期,不买', null, ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 20;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0 });
  ind.getRSI = () => 18;
  signal._onCandleClose({ ts: t0+60, open: 0.90, high: 0.92, low: 0.89, close: 0.91, volume: 0 });
  ind.getRSI = () => 16;
  signal._onCandleClose({ ts: t0+120, open: 0.91, high: 0.92, low: 0.90, close: 0.91, volume: 0 });
  ind.getRSI = () => 11;
  signal._onCandleClose({ ts: t0+180, open: 0.91, high: 0.92, low: 0.90, close: 0.91, volume: 0 });
});

// D5: 跌幅不够
test('D5: T0 只跌 8%(< 10%)→ 完全不触发', null, ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 8;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.92, close: 0.95, volume: 0 });
});

// D6: 持仓中第二次跌幅不重复入场(独立验证)
{
  const { signal, agg, ind } = makeSignal();
  const events = [];
  signal.on('BUY', e => events.push(e));
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 10;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0 });
  // T0 BUY,记录此时 events 长度
  const firstBuyCount = events.length;
  // 持仓中再跌幅
  ind.getRSI = () => 9;
  signal._onCandleClose({ ts: t0+60, open: 0.90, high: 0.90, low: 0.79, close: 0.81, volume: 0 });
  const secondBuyCount = events.length;
  if (firstBuyCount === 1 && secondBuyCount === 1) {
    console.log(`  ✓ D6: 持仓中 T+1 又跌 12% → 不重复入场 (BUY 事件还是 1 次)`);
    passed++;
  } else {
    console.log(`  ✗ D6: 期望 BUY 事件不增加,但从 ${firstBuyCount} 增到 ${secondBuyCount}`);
    failed++;
  }
}

// D7: 跌幅过期后又跌幅 → 新 crashCandle
test('D7: T0 跌幅 → 4 根后又跌幅 → 第 5 根触发', 'BUY', ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 25;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.88, close: 0.90, volume: 0 });
  ind.getRSI = () => 22;
  signal._onCandleClose({ ts: t0+60, open: 0.90, high: 0.91, low: 0.89, close: 0.90, volume: 0 });
  ind.getRSI = () => 20;
  signal._onCandleClose({ ts: t0+120, open: 0.90, high: 0.91, low: 0.89, close: 0.90, volume: 0 });
  ind.getRSI = () => 18;
  signal._onCandleClose({ ts: t0+180, open: 0.90, high: 0.91, low: 0.85, close: 0.86, volume: 0 });
  ind.getRSI = () => 16;
  signal._onCandleClose({ ts: t0+240, open: 0.86, high: 0.87, low: 0.85, close: 0.86, volume: 0 });
  // 第 5 根:新跌幅 + RSI 低
  ind.getRSI = () => 8;
  signal._onCandleClose({ ts: t0+300, open: 0.86, high: 0.86, low: 0.74, close: 0.76, volume: 0 });
});

// D8: 边界刚好 10%
test('D8: T0 刚好跌 10%(等于阈值)→ 触发', 'BUY', ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 12;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.0, low: 0.90, close: 0.92, volume: 0 });
});

// D9: 阳线
test('D9: 阳线(low > open)→ 不触发', null, ({ signal, agg, ind }) => {
  const t0 = Math.floor(Date.now() / 1000) - 600;
  ind.getRSI = () => 5;
  signal._onCandleClose({ ts: t0, open: 1.0, high: 1.10, low: 1.01, close: 1.08, volume: 0 });
});

console.log();
console.log(`========================================`);
console.log(` 总计: ${passed} 通过, ${failed} 失败`);
console.log('========================================');
process.exit(failed > 0 ? 1 : 0);
