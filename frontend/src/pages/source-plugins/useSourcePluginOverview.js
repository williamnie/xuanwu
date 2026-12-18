import { useCallback, useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { message } from '../../store/toastStore.js';
import { useToolInstall } from '../useToolInstall.js';
import { tx } from '../../i18n/tx.js';

const LOGIN_POLL_MS = 2000;
const UPGRADE_POLL_MS = 2000;

// 插件详情 · 概览的状态：现场检测、登录进度、依赖程序升级进度。
export function useOverview(plugin) {
  const [checks, setChecks] = useState(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [login, setLogin] = useState(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const refreshChecks = useCallback(async () => {
    setChecksLoading(true);
    try {
      setChecks(await sourcePluginsApi.checks(plugin.id));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.useSourcePluginOverview.1'));
    } finally {
      setChecksLoading(false);
    }
  }, [plugin.id]);
  useEffect(() => { refreshChecks(); }, [refreshChecks]);
  // 登录进行中时每 2s 取一次进度；结束后重新检测授权。
  useEffect(() => {
    if (login?.state !== 'running') return undefined;
    const timer = setTimeout(async () => {
      try {
        const data = await sourcePluginsApi.loginStatus(plugin.id);
        setLogin(data?.login || null);
        if (data?.login?.state !== 'running') refreshChecks();
      } catch { /* 下次重新检测时再看 */ }
    }, LOGIN_POLL_MS);
    return () => clearTimeout(timer);
  }, [login, plugin.id, refreshChecks]);
  const startLogin = async () => {
    setLoginBusy(true);
    try {
      const data = await sourcePluginsApi.startLogin(plugin.id);
      setLogin(data?.login || null);
      if (data?.login?.state !== 'running') refreshChecks();
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.useSourcePluginOverview.2'));
    } finally {
      setLoginBusy(false);
    }
  };
  const upgrade = useCliUpgrade(plugin, refreshChecks);
  const { install, installing, installError, run } = useToolInstall({
    start: async bin => (await sourcePluginsApi.cliInstall(plugin.id, bin))?.install,
    read: async bin => (await sourcePluginsApi.cliInstallStatus(plugin.id, bin))?.install,
    onInstalled: done => {
      message.success(tx('s.source-plugins.useSourcePluginOverview.6', { bin: done.bin }));
      refreshChecks();
    },
  });
  useEffect(() => { if (installError) message.error(installError); }, [installError]);
  return { checks, checksLoading, login, loginBusy, onLogin: startLogin, onRefreshChecks: refreshChecks, ...upgrade, install, installing, onInstall: run };
}

/** 依赖程序升级：用户点了才升级；后台运行，每 2s 取一次进度，结束后重新检测版本。 */
function useCliUpgrade(plugin, refreshChecks) {
  const [upgrades, setUpgrades] = useState({});
  const [upgradeBusy, setUpgradeBusy] = useState('');
  const running = Object.values(upgrades).find(item => item?.state === 'running');
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(async () => {
      try {
        const data = await sourcePluginsApi.cliUpgradeStatus(plugin.id, running.bin);
        const next = data?.upgrade;
        if (!next) return;
        setUpgrades(current => ({ ...current, [next.bin]: next }));
        if (next.state === 'succeeded') message.success(tx('s.source-plugins.useSourcePluginOverview.3', { bin: next.bin, to: next.to }));
        if (next.state === 'failed') message.error(tx('s.source-plugins.useSourcePluginOverview.4', { bin: next.bin }));
        if (next.state !== 'running') refreshChecks();
      } catch { /* 下一轮再取 */ }
    }, UPGRADE_POLL_MS);
    return () => clearTimeout(timer);
  }, [running, plugin.id, refreshChecks]);
  const onUpgrade = async bin => {
    setUpgradeBusy(bin);
    try {
      const data = await sourcePluginsApi.cliUpgrade(plugin.id, bin);
      if (data?.upgrade) setUpgrades(current => ({ ...current, [bin]: data.upgrade }));
    } catch (error) {
      message.error(error.message || tx('s.source-plugins.useSourcePluginOverview.5'));
    } finally {
      setUpgradeBusy('');
    }
  };
  return { upgrades, upgradeBusy, onUpgrade };
}
