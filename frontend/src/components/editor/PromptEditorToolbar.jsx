import {
  Bold,
  Code,
  Heading2,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
} from 'lucide-react';
import { tx } from '../../i18n/tx.js';

export default function PromptEditorToolbar({ editor, onPickImage, uploading }) {
  const button = (label, icon, active, onClick) => (
    <button type="button" className={`prompt-tool ${active ? 'active' : ''}`} onClick={onClick} title={label}>
      {icon}
    </button>
  );
  return (
    <div className="prompt-toolbar">
      {button(tx('s.components.editor.PromptEditorToolbar.1'), <Heading2 size={15} />, editor.isActive('heading', { level: 2 }), () => editor.chain().focus().toggleHeading({ level: 2 }).run())}
      {button(tx('s.components.editor.PromptEditorToolbar.2'), <Bold size={15} />, editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.3'), <Italic size={15} />, editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.4'), <Code size={15} />, editor.isActive('code'), () => editor.chain().focus().toggleCode().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.5'), <List size={15} />, editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.6'), <ListOrdered size={15} />, editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.7'), <Quote size={15} />, editor.isActive('blockquote'), () => editor.chain().focus().toggleBlockquote().run())}
      {button(tx('s.components.editor.PromptEditorToolbar.8'), <LinkIcon size={15} />, editor.isActive('link'), () => setLink(editor))}
      <button type="button" className="prompt-tool image" onClick={onPickImage} disabled={uploading} title={tx('s.components.editor.PromptEditorToolbar.9')}>
        <ImagePlus size={15} /> {uploading ? tx('s.components.editor.PromptEditorToolbar.10') : tx('s.components.editor.PromptEditorToolbar.11')}
      </button>
    </div>
  );
}

function setLink(editor) {
  const previous = editor.getAttributes('link').href || '';
  const href = window.prompt(tx('s.components.editor.PromptEditorToolbar.12'), previous);
  if (href === null) return;
  if (href === '') {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
}
