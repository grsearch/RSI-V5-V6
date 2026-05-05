/**
 * RSI<10 + Volume V5 主入口
 * ===========================
 * 启动:  node main.js
 * DRY_RUN: DRY_RUN=1 node main.js
 *
 * 默认端口: dashboard 3001
 */
const path = require('path');
const fs = require('fs');
const TokenPoolManager = require('./src/data/TokenPoolManager');
const TokenAgeResolver = require('./src/data/TokenAgeResolver');
const DashboardServer = require('./src/dashboard/DashboardServer');
const DailyReporter = require('./src/reports/DailyReporter');
const TradeLogger = require('./src/data/TradeLogger');
const HeliusClient = require('./src/data/HeliusClient');
const StrategyOrchestrator = require('./src/strategies/StrategyOrchestrator');
const { loadConfig } = require('./src/config');

async function main() {
  const config = loadConfig();
  console.log('========================================');
  console.log(` Drop+RSI V5 (跌幅版,无量能,CU 优化)`);
  console.log(`  DRY_RUN: ${config.dryRun ? 'YES' : 'NO (LIVE!)'}`);
  console.log(`  Dashboard: http://localhost:${config.dashboardPort}`);
  console.log(`  Daily report: ${config.dailyReportTime}`);
  console.log(`  入场: 跌幅 ≥ ${(config.strategy.dropPctThreshold*100).toFixed(0)}% + RSI<${config.strategy.rsiBuyThreshold} (T0/T+1/T+2 共 ${config.strategy.dropRsiWindowBars+1} 根)`);
  console.log(`  出场: STOP -8% / TIME 15min / RSI≥80 / RSI下穿70`);
  console.log(`  Birdeye CU: ~12 CU/币/5min(market-data 12 CU,无 BirdeyeFeed)`);
  console.log('========================================\n');

  // 数据持久化
  const tradeLogger = new TradeLogger({
    dataDir: path.join(__dirname, 'data'),
    logsDir: path.join(__dirname, 'logs'),
  });

  // Token age 解析器(Birdeye + Helius fallback,带永久缓存)
  const ageResolver = new TokenAgeResolver({
    birdeyeApiKey: config.birdeyeApiKey,
    heliusApiKey: config.heliusApiKey,
  });

  // Helius 数据源
  const helius = new HeliusClient({
    apiKey: config.heliusApiKey,
    endpoint: config.heliusEndpoint,
    region: config.heliusRegion,
  });

  // Token 池管理
  const tokenPool = new TokenPoolManager({
    minFdv: config.minFdv,
    minLpUsd: config.minLpUsd,
    refreshIntervalMs: 5 * 60 * 1000,    // 5 分钟刷新一次(节省 CU)
    ageResolver,
    onTokenRemoved: async (token, reason) => {
      console.log(`[POOL] 移除 ${token.symbol}: ${reason}`);
      await orchestrator.forceClosePosition(token.address, 'POOL_REMOVE_' + reason);
    },
  });

  // 策略协调器(管理每个 token 的 signal 实例)
  const orchestrator = new StrategyOrchestrator({
    helius,
    tokenPool,
    tradeLogger,
    config,
    dryRun: config.dryRun,
  });

  // Dashboard
  const dashboard = new DashboardServer({
    port: config.dashboardPort,
    tokenPool,
    orchestrator,
    tradeLogger,
    onAddToken: async (req) => {
      // 来自手动 UI 或 webhook
      return await tokenPool.addToken(req);
    },
  });

  // 每日报告(BJT 8AM)
  const reporter = new DailyReporter({
    tradeLogger,
    tokenPool,
    outputDir: path.join(__dirname, 'data', 'reports'),
    bjtHour: config.dailyReportHour,  // 默认 8
  });

  // 启动顺序
  await tradeLogger.init();
  await tokenPool.init();
  await orchestrator.init();
  await dashboard.start();
  reporter.start();

  // 优雅关停
  process.on('SIGINT', async () => {
    console.log('\n[SHUTDOWN] 关闭中...');
    await orchestrator.shutdownAll();   // 平掉所有持仓
    await dashboard.stop();
    process.exit(0);
  });
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
