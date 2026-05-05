/**
 * WickReversalSignal (V5 - 跌幅版)
 * ================================
 * 入场逻辑(纯 closed-bar):
 *   T0: 该根 1m K 线 (low - open) / open <= -10%  → 标记为 "crashCandle"
 *   T0/T+1/T+2: 任一根 closed-bar RSI(7) < 13  → BUY
 *
 *   也就是说:跌幅 K 线发生后,3 根窗口内(含自身)只要 RSI 满足就买
 *
 * 出场(不变):
 *   1. STOP_LOSS  连续 2 tick price <= entry × 0.92
 *   2. TIME_STOP  持仓 >= 15 分钟
 *   3. RSI_PANIC  stepRSI >= 80
 *   4. RSI_CROSS_DOWN_70  closed-bar RSI 从 ≥70 下穿 70
 *
 * 设计要点:
 *   - 不依赖 volume(数据源不稳)
 *   - 不依赖 intra-candle(stepRSI 噪音)
 *   - 完全 closed-bar 触发,信号最稳
 *   - 进场延迟最差 60s(T0 关闭后立即判),平均 30s
 */
const EventEmitter = require('events');

class WickReversalSignal extends EventEmitter {
  constructor(opts) {
    super();
    this.tokenMeta = opts.tokenMeta;
    this.agg = opts.candleAggregator;
    this.ind = opts.indicatorEngine;
    this.cfg = opts.config;

    // 状态
    this.position = null;
    this.lastExitTs = 0;
    this.dailyTradeCount = 0;
    this.dailyResetTs = this._bjtTodayStart();

    // 跌幅 K 线追踪:存最近一根满足跌幅条件的 candle
    this.crashCandle = null;
    // 防止同一根 candle 重复 RSI 检查
    this._lastCheckedRsiCandleTs = null;

    // 出场用
    this._lastCrossedDownCandleTs = null;

    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.agg.on('candle:closed', (c) => this._onCandleClose(c));
    this.agg.on('tick', (tick) => this._onTick(tick));
  }

  stop() { this.started = false; }

  // ============================================================
  // Candle 关闭:入场检查
  // ============================================================
  _onCandleClose(candle) {
    if (!this.started) return;

    if (this.position) {
      // 持仓中,但仍维护 crashCandle 状态(可选,本笔不入新仓)
      this._updateCrashCandle(candle);
      return;
    }

    // 1. 检查这根 candle 是否构成新的"跌幅 K 线"
    this._updateCrashCandle(candle);

    // 2. 如果有活跃的 crashCandle(在窗口内),检查 RSI 是否满足
    if (!this.crashCandle) return;

    const candlesSinceCrash = (candle.ts - this.crashCandle.ts) / 60;
    if (candlesSinceCrash > this.cfg.dropRsiWindowBars) {
      // 超过窗口(默认 2 → 含 T0 共 3 根),作废
      this.crashCandle = null;
      return;
    }

    // 防止同一根 candle 重复触发
    if (this._lastCheckedRsiCandleTs === candle.ts) return;
    this._lastCheckedRsiCandleTs = candle.ts;

    // 3. 检查这根 candle 关闭时的 RSI(7)
    const rsi = this.ind.getRSI();
    if (rsi == null) return;

    if (rsi >= this.cfg.rsiBuyThreshold) {
      this._skip('RSI_TOO_HIGH', {
        rsi: rsi.toFixed(2),
        bar: Math.floor(candlesSinceCrash),
        dropPct: (this.crashCandle.dropPct * 100).toFixed(1) + '%',
      });
      return;
    }

    // ✅ 触发入场
    this._tryEnter({
      price: candle.close,
      ts: (candle.ts + 60) * 1000,
      rsi,
      crashCandle: this.crashCandle,
      barOffset: Math.floor(candlesSinceCrash),
    });
  }

  /**
   * 检查这根 candle 是否构成新的跌幅 K 线
   * 用 (low - open) / open <= -10%(Q1=A 选项)
   *
   * 注意:加 1e-9 epsilon 避免浮点数误差(例 0.90/1.0 = -0.0999999998)
   */
  _updateCrashCandle(candle) {
    if (!candle.open || candle.open <= 0) return;
    const dropPct = (candle.low - candle.open) / candle.open;
    if (dropPct <= -this.cfg.dropPctThreshold + 1e-9) {
      // 这根是新的跌幅 K 线(覆盖之前的)
      this.crashCandle = {
        ts: candle.ts,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        dropPct,
      };
    }
  }

  // ============================================================
  // Tick 处理:只用于出场
  // ============================================================
  _onTick(tick) {
    if (!this.started) return;
    this._resetDailyIfNeeded(tick.ts);

    if (this.position) {
      const stepRsi = this.ind.getStepRSI();
      this._checkExit(tick.price, stepRsi, tick.ts);
    }
  }

  _tryEnter({ price, ts, rsi, crashCandle, barOffset }) {
    if (ts - this.lastExitTs < this.cfg.cooldownAfterExitSec * 1000) {
      this._skip('COOLDOWN', { sinceExit: ((ts-this.lastExitTs)/1000).toFixed(0)+'s' });
      return;
    }
    if (this.dailyTradeCount >= this.cfg.maxDailyTradesPerToken) {
      this._skip('DAILY_LIMIT', { count: this.dailyTradeCount });
      return;
    }
    const ageMin = (ts - this.tokenMeta.listedAt) / 60_000;
    if (ageMin < this.cfg.minTokenAgeMinutes) {
      this._skip('TOO_YOUNG', { ageMin: ageMin.toFixed(1) });
      return;
    }

    this.position = {
      entryPrice: price,
      entryTs: ts,
      entryRsi: rsi,
      peakPrice: price,
      hardStopPrice: price * (1 + this.cfg.stopLossPct),
      timeStopTs: ts + this.cfg.maxHoldMinutes * 60_000,
      stopLossViolationCount: 0,
      crashCandleTs: crashCandle.ts,
      crashDropPct: crashCandle.dropPct,
    };
    this.dailyTradeCount++;

    // 触发后清除 crashCandle(避免下一根又触发)
    this.crashCandle = null;

    const reason = `Drop${(crashCandle.dropPct*100).toFixed(1)}% + RSI<${this.cfg.rsiBuyThreshold}(${rsi.toFixed(1)}) [bar+${barOffset}]`;
    this.emit('BUY', {
      address: this.tokenMeta.address,
      symbol: this.tokenMeta.symbol,
      price, ts, rsi,
      reason,
    });
  }

  // ============================================================
  // 出场逻辑(不变)
  // ============================================================
  _checkExit(price, stepRsi, ts) {
    const p = this.position;
    if (!p) return;
    if (price > p.peakPrice) p.peakPrice = price;

    let exit = null;

    // 1. STOP_LOSS:连续 2 tick 确认
    if (price <= p.hardStopPrice) {
      p.stopLossViolationCount++;
      if (p.stopLossViolationCount >= 2) {
        exit = { reason: 'STOP_LOSS', price };
      }
    } else {
      p.stopLossViolationCount = 0;
    }

    // 2. TIME_STOP
    if (!exit && ts * 1000 >= p.timeStopTs) {
      exit = { reason: 'TIME_STOP', price };
    }

    // 3. RSI_PANIC(stepRSI >= 80)
    if (!exit && stepRsi != null && stepRsi >= this.cfg.rsiSellHard) {
      exit = { reason: `RSI_PANIC(${stepRsi.toFixed(1)}>=80)`, price };
    }

    // 4. RSI_CROSS_DOWN_70(closed-bar)
    if (!exit && this._closedBarCrossedDown70()) {
      const closedRsi = this.ind.getRSI();
      const prevClosedRsi = this.ind.getPrevRSI();
      exit = {
        reason: `RSI_CROSS_DOWN_70(${prevClosedRsi.toFixed(1)}→${closedRsi.toFixed(1)})`,
        price,
      };
    }

    if (exit) {
      this.emit('SELL', {
        address: this.tokenMeta.address,
        symbol: this.tokenMeta.symbol,
        price: exit.price,
        ts: ts * 1000,
        reason: exit.reason,
        entryPrice: p.entryPrice,
      });
      this.position = null;
      this.lastExitTs = ts * 1000;
    }
  }

  _closedBarCrossedDown70() {
    const closedRsi = this.ind.getRSI();
    const prevClosedRsi = this.ind.getPrevRSI();
    if (closedRsi == null || prevClosedRsi == null) return false;

    const crossed = prevClosedRsi >= this.cfg.rsiSellCrossDown
                 && closedRsi < this.cfg.rsiSellCrossDown;
    if (!crossed) return false;

    const lastTs = this._getLastClosedCandleTs();
    if (lastTs === this._lastCrossedDownCandleTs) return false;
    this._lastCrossedDownCandleTs = lastTs;
    return true;
  }

  _getLastClosedCandleTs() {
    const completed = this.agg.getCompletedCandles(1);
    return completed.length > 0 ? completed[0].ts : null;
  }

  // ============================================================
  _resetDailyIfNeeded(ts) {
    const todayStart = this._bjtTodayStart(ts);
    if (todayStart > this.dailyResetTs) {
      this.dailyTradeCount = 0;
      this.dailyResetTs = todayStart;
    }
  }

  _bjtTodayStart(ts) {
    const t = ts || Math.floor(Date.now() / 1000);
    const bjt = t + 8 * 3600;
    return Math.floor(bjt / 86400) * 86400 - 8 * 3600;
  }

  _skip(type, info) {
    this.emit('SKIP', {
      address: this.tokenMeta.address,
      symbol: this.tokenMeta.symbol,
      type, info,
    });
  }
}

module.exports = WickReversalSignal;
