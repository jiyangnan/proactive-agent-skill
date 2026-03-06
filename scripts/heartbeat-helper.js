#!/usr/bin/env node

/**
 * 心跳辅助脚本
 * 帮助 Agent 管理心跳任务、检测异常、汇报问题
 */

const fs = require('fs');
const path = require('path');

const HEARTBEAT_PATH = path.join(process.cwd(), 'HEARTBEAT.md');
const STATE_PATH = path.join(process.cwd(), 'memory', 'heartbeat-state.json');
const DAILY_MEMORY_PATH = () => {
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return path.join(process.cwd(), 'memory', `${dateStr}.md`);
};

/**
 * 加载心跳状态
 */
function loadHeartbeatState() {
  if (!fs.existsSync(STATE_PATH)) {
    return {
      lastChecks: {},
      lastHeartbeat: null
    };
  }

  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf-8'));
  } catch (e) {
    console.warn('⚠️  加载心跳状态失败，将创建新的');
    return {
      lastChecks: {},
      lastHeartbeat: null
    };
  }
}

/**
 * 保存心跳状态
 */
function saveHeartbeatState(state) {
  const dir = path.dirname(STATE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf-8');
}

/**
 * 检查任务是否需要运行
 */
function shouldRunTask(taskId, intervalHours) {
  const state = loadHeartbeatState();
  const lastCheck = state.lastChecks[taskId];

  if (!lastCheck) {
    return true; // 首次运行
  }

  const now = Date.now();
  const hoursSinceLast = (now - lastCheck) / (1000 * 60 * 60);

  return hoursSinceLast >= intervalHours;
}

/**
 * 记录任务检查时间
 */
function recordTaskCheck(taskId) {
  const state = loadHeartbeatState();
  state.lastChecks[taskId] = Date.now();
  state.lastHeartbeat = Date.now();
  saveHeartbeatState(state);
}

/**
 * 监控任务执行并检测异常
 */
function runWithMonitoring(taskName, task, options = {}) {
  const {
    maxDuration = 30000, // 默认 30 秒
    maxMemoryDelta = 100 * 1024 * 1024, // 默认 100MB
    onSuccess = null,
    onFailure = null
  } = options;

  const startTime = Date.now();
  const startMemory = process.memoryUsage().rss;

  console.log(`🔄 开始执行任务: ${taskName}`);

  try {
    const result = task();

    const duration = Date.now() - startTime;
    const memoryDelta = process.memoryUsage().rss - startMemory;

    const anomalies = [];

    // 检查执行时间
    if (duration > maxDuration) {
      anomalies.push({
        type: 'PERFORMANCE',
        metric: 'duration',
        actual: duration,
        threshold: maxDuration,
        severity: 'warning',
        message: `执行时间 ${duration}ms 超过阈值 ${maxDuration}ms`
      });
    }

    // 检查内存增长
    if (memoryDelta > maxMemoryDelta) {
      anomalies.push({
        type: 'MEMORY',
        metric: 'leak',
        actual: memoryDelta,
        threshold: maxMemoryDelta,
        severity: 'warning',
        message: `内存增长 ${formatBytes(memoryDelta)} 超过阈值 ${formatBytes(maxMemoryDelta)}`
      });
    }

    console.log(`✅ 任务完成: ${taskName} (${duration}ms)`);

    if (anomalies.length > 0) {
      console.warn(`⚠️  发现异常:`, anomalies);
    }

    if (onSuccess) onSuccess(result, anomalies);

    return {
      success: true,
      result,
      anomalies,
      duration,
      memoryDelta
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`❌ 任务失败: ${taskName}`, error.message);

    if (onFailure) onFailure(error);

    return {
      success: false,
      error: error.message,
      duration
    };
  }
}

/**
 * 格式化字节数
 */
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';

  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * 标准化异常汇报
 */
function formatAnomalyReport(anomaly) {
  const { severity, title, problem, evidence, impact, recommendations } = anomaly;

  const severityEmoji = {
    critical: '🚨',
    warning: '⚠️',
    info: 'ℹ️'
  };

  let report = `${severityEmoji[severity]} ${title}\n\n`;

  report += `## 问题描述\n${problem}\n\n`;

  if (evidence) {
    report += `## 证据\n`;
    if (Array.isArray(evidence)) {
      evidence.forEach(item => {
        report += `- ${item.message || item}\n`;
      });
    } else {
      report += `${evidence}\n`;
    }
    report += '\n';
  }

  if (impact) {
    report += `## 影响\n${impact}\n\n`;
  }

  if (recommendations && recommendations.length > 0) {
    report += `## 建议方案\n`;
    recommendations.forEach((rec, i) => {
      report += `${i + 1}. ${rec}\n`;
    });
    report += '\n';
  }

  return report;
}

/**
 * 记录异常到 daily memory
 */
function logAnomalyToMemory(anomaly) {
  const memoryPath = DAILY_MEMORY_PATH();
  const dir = path.dirname(memoryPath);

  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const timestamp = new Date().toISOString();
  const entry = `## ${timestamp} - 主动发现${anomaly.severity === 'critical' ? '严重' : ''}问题\n\n` +
    `**类型**: ${anomaly.type || 'UNKNOWN'}\n` +
    `**严重程度**: ${anomaly.severity}\n` +
    `**问题**: ${anomaly.problem}\n` +
    `**行动**: ${anomaly.action || '已汇报给用户，等待决策'}\n\n` +
    `---\n\n`;

  // 如果文件存在，追加；否则创建
  if (fs.existsSync(memoryPath)) {
    fs.appendFileSync(memoryPath, entry, 'utf-8');
  } else {
    fs.writeFileSync(memoryPath, `# ${path.basename(memoryPath, '.md')}\n\n${entry}`, 'utf-8');
  }

  console.log(`📝 异常已记录到: ${memoryPath}`);
}

/**
 * 心跳任务包装器
 */
function createHeartbeatTask(taskId, intervalHours, task) {
  return {
    id: taskId,
    intervalHours,
    check: () => shouldRunTask(taskId, intervalHours),
    run: () => {
      recordTaskCheck(taskId);
      return task();
    }
  };
}

// 主函数
function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
心跳辅助脚本

用法：
  require('./skills/proactive-agent-skill/scripts/heartbeat-helper.js')

API:
  - loadHeartbeatState() - 加载心跳状态
  - saveHeartbeatState(state) - 保存心跳状态
  - shouldRunTask(taskId, intervalHours) - 检查任务是否需要运行
  - recordTaskCheck(taskId) - 记录任务检查时间
  - runWithMonitoring(taskName, task, options) - 监控任务执行
  - formatAnomalyReport(anomaly) - 格式化异常汇报
  - logAnomalyToMemory(anomaly) - 记录异常到 daily memory
  - createHeartbeatTask(taskId, intervalHours, task) - 创建心跳任务

示例：
  const { runWithMonitoring, shouldRunTask, recordTaskCheck } = require('...');

  if (shouldRunTask('memoryMaintenance', 24)) {
    runWithMonitoring(
      '记忆维护',
      () => runMemoryMaintenance(),
      {
        maxDuration: 60000,
        onSuccess: (result, anomalies) => {
          if (anomalies.length > 0) {
            // 汇报异常
          }
        }
      }
    );
    recordTaskCheck('memoryMaintenance');
  }
    `);
    return;
  }

  console.log('💡 心跳辅助脚本已加载');
}

if (require.main === module) {
  main();
}

module.exports = {
  loadHeartbeatState,
  saveHeartbeatState,
  shouldRunTask,
  recordTaskCheck,
  runWithMonitoring,
  formatAnomalyReport,
  logAnomalyToMemory,
  createHeartbeatTask
};
