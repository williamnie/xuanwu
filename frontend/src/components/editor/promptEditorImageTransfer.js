export function imageFilesFromTransfer(dataTransfer, allowFiles = false) {
  const accept = allowFiles ? Boolean : isPromptEditorImageFile;
  const files = Array.from(dataTransfer?.files || []).filter(accept);
  if (files.length > 0) return files;

  return Array.from(dataTransfer?.items || []).flatMap((item) => {
    if (item?.kind !== 'file') return [];
    const file = item.getAsFile?.();
    return accept(file) ? [file] : [];
  });
}

export function promptEditorImageFiles(files) {
  return Array.from(files || []).filter(isPromptEditorImageFile);
}

/** 粘贴 / 拖入：默认只收图片；[allowFiles] 时（玄武对话，2026-11-28）任意文件都收。 */
export function handlePromptEditorImageTransfer(dataTransfer, uploadFiles, allowFiles = false) {
  const images = imageFilesFromTransfer(dataTransfer, allowFiles);
  if (images.length === 0) return false;
  uploadFiles(images);
  return true;
}

export function isPromptEditorImageFile(file) {
  if (!file) return false;
  return isImageMime(file.type) || /\.(?:png|jpe?g|gif|webp)$/i.test(String(file.name || ''));
}

function isImageMime(type) {
  return String(type || '').startsWith('image/');
}
