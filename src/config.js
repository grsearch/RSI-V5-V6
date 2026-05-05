/**
 * 配置中心
 * ========
 * 所有参数从 config.json 读取,环境变量优先
 */
const fs = require('fs');
const path = require('path');

function loadConfig() {
  const configPath = path.join(__dirname, '..', 'config.json');
  let fileConfig = {};
  if (fs.existsSync(configPath)) {
    fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  }

  return {
    // 运行模式
    dryRun: process.env.DRY_RUN === '1' || fileConfig.dryRun || false,

    // Helius
    heliusApiKey: process.env.HELIUS_API_KEY || fileConfig.heliusApiKey || '',
    heliusEndpoint: fileConfig.heliusEndpoint || 'wss://laserstream-mainnet.helius-rpc.com',
    heliusRegion: fileConfig.heliusRegion || 'tokyo',

    // Birdeye(用于 token age, FDV/LP 元数据, 历史 K 线)
    birdeyeApiKey: process.env.BIRDEYE_API_KEY || fileConfig.birdeyeApiKey || '',

    // 钱包(实盘必须)
    walletPrivateKey: process.env.WALLET_PRIVATE_KEY || fileConfig.walletPrivateKey || '',

    // Dashboard
    dashboardPort: parseInt(process.env.DASHBOARD_PORT || fileConfig.dashboardPort || 3001),

    // Token 池过滤(自动移除阈值)
    minFdv: fileConfig.minFdv || 30000,           // 你要求的:FDV < 30K 移除
    minLpUsd: fileConfig.minLpUsd || 10000,       // 你要求的:LP < 10K 移除

    // 仓位
    positionSizeSol: fileConfig.positionSizeSol || 0.5,    // 单笔 SOL
    maxLpPercent: fileConfig.maxLpPercent || 0.015,        // 单笔不超过 LP 1.5%
    maxTotalExposureSol: fileConfig.maxTotalExposureSol || 5,  // 总敞口上限

    // 策略参数
    strategy: {
      rsiPeriod: 7,
      rsiBuyThreshold: 13,            // RSI < 13 才买

      // 入场:跌幅触发(替代量能)
      dropPctThreshold: 0.10,         // (low - open)/open <= -10% → 跌幅 K 线
      dropRsiWindowBars: 2,           // T0/T+1/T+2 三根窗口检查 RSI

      // 出场
      rsiSellCrossDown: 70,
      rsiSellHard: 80,
      stopLossPct: -0.08,
      maxHoldMinutes: 15,

      // Rug 防护(占位,等后续补)
      rugProtection: {
        lpDrainPct: 0.30,
        topHolderPct: 0.70,
        checkAuthority: true,
      },

      // 风控
      cooldownAfterExitSec: 60,
      maxDailyTradesPerToken: 5,
      minTokenAgeMinutes: 30,
    },

    // 每日报告
    dailyReportHour: fileConfig.dailyReportHour || 8,
    dailyReportTime: '08:00 BJT',

    // Webhook
    webhookEnabled: fileConfig.webhookEnabled !== false,
  };
}

module.exports = { loadConfig };
