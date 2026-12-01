import { useEffect, useState } from 'react';
import { Download, File, FileArchive, Image as ImageIcon, Mic, Video } from 'lucide-react';
import { inboxApi } from '../../api/inbox.js';
import { message as toast } from '../../store/toastStore';
import { tx } from '../../i18n/tx.js';

const ICONS = { image: ImageIcon, video: Video, audio: Mic, file: File };

// 消息里的附件（personal-agent-experience 10.4）：只显示名字；图片点开才取缩略图，其它点了才下载。
// 文件由中心经来源插件取（钉钉用 dws），取过一次后中心有缓存。
export default function MessageAttachments({ attachments = [] }) {
  if (!attachments.length) return null;
  return (
    <div className="messages-attachments">
      {attachments.map(item => (item.kind === 'image'
        ? <ImagePreview item={item} key={item.ref} />
        : <FileChip item={item} key={item.ref} />))}
    </div>
  );
}

function ImagePreview({ item }) {
  const [state, setState] = useState({ url: '', loading: false, error: '' });
  useEffect(() => () => { if (state.url) URL.revokeObjectURL(state.url); }, [state.url]);
  const load = async () => {
    setState({ url: '', loading: true, error: '' });
    try {
      const blob = await inboxApi.attachment(item.ref);
      setState({ url: URL.createObjectURL(blob), loading: false, error: '' });
    } catch (error) {
      setState({ url: '', loading: false, error: error.message || tx('s.messages.MessageAttachments.1') });
    }
  };
  if (state.url) {
    return <a className="messages-attachment-image" href={state.url} rel="noreferrer" target="_blank"><img alt={item.name} src={state.url} /></a>;
  }
  return (
    <button className="messages-attachment" disabled={state.loading} onClick={load} title={state.error || tx('s.messages.MessageAttachments.2')} type="button">
      <ImageIcon aria-hidden="true" size={14} />
      <span>{item.name}</span>
      <small>{state.loading ? tx('s.messages.MessageAttachments.3') : state.error ? tx('s.messages.MessageAttachments.4') : tx('s.messages.MessageAttachments.5')}</small>
    </button>
  );
}

function FileChip({ item }) {
  const [busy, setBusy] = useState(false);
  const Icon = /\.(zip|rar|7z|tar|gz)$/i.test(item.name) ? FileArchive : ICONS[item.kind] || File;
  const download = async () => {
    setBusy(true);
    try {
      const blob = await inboxApi.attachment(item.ref, { download: true });
      const url = URL.createObjectURL(blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: item.name });
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      toast.error(error.message || tx('s.messages.MessageAttachments.6'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="messages-attachment" disabled={busy} onClick={download} type="button">
      <Icon aria-hidden="true" size={14} />
      <span>{item.name}</span>
      <small>{busy ? tx('s.messages.MessageAttachments.3') : <><Download aria-hidden="true" size={13} /> {tx('s.messages.MessageAttachments.7')}</>}</small>
    </button>
  );
}
