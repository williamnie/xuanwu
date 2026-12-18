import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { systemApi } from '../../api/system.js';
import { tx } from '../../i18n/tx.js';

// 上手第 1 步用的工具清单：消息来源的命令行工具取自各插件清单，herdr 单独查；哪个装了、哪个能一键装都以后端现场检测为准。

const USES = { dws: 'onboarding.tools.useDws', 'lark-cli': 'onboarding.tools.useLark', herdr: 'onboarding.tools.useHerdr' };
const HERDR_DOC = 'https://herdr.dev/docs/install/';

export function buildTools(plugins, herdr) {
  const tools = (plugins || []).flatMap(plugin => (plugin.requires || [])
    .filter(item => USES[item.bin])
    .map(item => ({ bin: item.bin, name: plugin.name, plugin: plugin.id, use: tx(USES[item.bin]), installed: item.installed === true, install: item.install || '', doc: item.install_doc || '' })));
  // herdr 状态读不到时不列出来，免得把没查清的说成装好了。
  if (herdr) tools.push({ bin: 'herdr', name: tx('onboarding.tools.herdrName'), plugin: '', use: tx(USES.herdr), installed: !herdr.needed, install: 'ready', doc: HERDR_DOC });
  return tools;
}

export async function loadTools() {
  const [list, herdr] = await Promise.all([sourcePluginsApi.list(), systemApi.herdrInstall().catch(() => null)]);
  return buildTools(list?.plugins, herdr);
}

export async function startToolInstall(tool) {
  return (await (tool.plugin ? sourcePluginsApi.cliInstall(tool.plugin, tool.bin) : systemApi.startHerdrInstall()))?.install || null;
}

export async function readToolInstall(tool) {
  return (await (tool.plugin ? sourcePluginsApi.cliInstallStatus(tool.plugin, tool.bin) : systemApi.herdrInstall()))?.install || null;
}
