/**
 * GSR File Saver Utility.
 * Provides a unified API for exporting files using the native OS "Save Location" dialog box
 * (File System Access API `showSaveFilePicker`) with automatic fallback to direct download.
 */
import { GSRNotices } from './notices.mjs';

export const GSRFileSaver = {
  /**
   * Infer MIME type and description from suggested filename extension.
   * @param {string} filename
   * @returns {{mimeType: string, description: string, ext: string}}
   */
  getFormatInfo(filename) {
    const ext = filename.includes('.')
      ? filename.substring(filename.lastIndexOf('.')).toLowerCase()
      : '';
    switch (ext) {
      case '.csv':
        return { mimeType: 'text/csv', description: 'CSV File (*.csv)', ext };
      case '.json':
        return {
          mimeType: 'application/json',
          description: 'JSON File (*.json)',
          ext,
        };
      case '.png':
        return { mimeType: 'image/png', description: 'PNG Image (*.png)', ext };
      case '.svg':
        return {
          mimeType: 'image/svg+xml',
          description: 'SVG Vector Map (*.svg)',
          ext,
        };
      case '.zip':
        return {
          mimeType: 'application/zip',
          description: 'Zip Archive (*.zip)',
          ext,
        };
      case '.czml':
        return {
          mimeType: 'application/json',
          description: 'CZML 3D Track (*.czml)',
          ext,
        };
      case '.kml':
        return {
          mimeType: 'application/vnd.google-earth.kml+xml',
          description: 'KML 3D Track (*.kml)',
          ext,
        };
      default:
        return {
          mimeType: 'application/octet-stream',
          description: 'File',
          ext,
        };
    }
  },

  /**
   * Normalize content (Blob, string, data URL, or ArrayBuffer) into a Blob.
   * @param {Blob|string|ArrayBuffer} content
   * @param {{mimeType: string, description: string, ext: string}} format
   * @returns {Blob}
   * @private
   */
  _toBlob(content, format) {
    if (content instanceof Blob) {
      return content;
    }
    if (typeof content === 'string') {
      if (content.startsWith('data:')) {
        const commaIdx = content.indexOf(',');
        const header = commaIdx === -1 ? content : content.slice(0, commaIdx);
        const payload = commaIdx === -1 ? '' : content.slice(commaIdx + 1);
        const mimeMatch = header.match(/^data:([^;]*)/);
        const mime = mimeMatch ? mimeMatch[1] : format.mimeType;
        const isBase64 = header.includes(';base64');
        if (isBase64) {
          const bstr = atob(payload);
          let n = bstr.length;
          const u8arr = new Uint8Array(n);
          while (n--) {
            u8arr[n] = bstr.charCodeAt(n);
          }
          return new Blob([u8arr], { type: mime });
        }
        const text = decodeURIComponent(payload);
        return new Blob([text], { type: mime });
      }
      const mime =
        format.mimeType !== 'application/octet-stream'
          ? `${format.mimeType};charset=utf-8`
          : 'text/plain;charset=utf-8';
      return new Blob([content], { type: mime });
    }
    return new Blob([content], { type: format.mimeType });
  },

  /**
   * Overwrite an existing file in place using its FileSystemFileHandle.
   * Falls back to saveFile() if the handle is no longer valid (e.g. file moved
   * or deleted), but returns false without saving if the user denies write
   * permission or aborts.
   * @param {Blob|string|ArrayBuffer} content - Content to write
   * @param {FileSystemFileHandle} fileHandle - Existing file handle to overwrite
   * @param {string} suggestedName - Fallback filename if the handle can't be written
   * @param {{onFallback?: () => void}} [options] - Optional callback invoked if falling back to saveFile()
   * @returns {Promise<boolean>} True if saved, false if denied or cancelled
   */
  async overwriteFile(content, fileHandle, suggestedName, options) {
    if (!fileHandle || typeof fileHandle.createWritable !== 'function') {
      options?.onFallback?.();
      return this.saveFile(content, suggestedName);
    }
    const format = this.getFormatInfo(suggestedName);
    const blob = this._toBlob(content, format);
    let writable = null;
    try {
      writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (err) {
      if (writable && typeof writable.abort === 'function') {
        await writable.abort().catch(() => {});
      }
      if (
        err?.name === 'AbortError' ||
        err?.name === 'NotAllowedError' ||
        err?.name === 'SecurityError'
      ) {
        return false;
      }
      console.warn(
        'Direct overwrite failed, falling back to Save As dialog:',
        err,
      );
      options?.onFallback?.();
      const fallbackOptions =
        err?.name === 'NotFoundError' ? undefined : { startIn: fileHandle };
      return this.saveFile(content, suggestedName, undefined, fallbackOptions);
    }
  },

  /**
   * Save content (Blob, string, data URL, or ArrayBuffer) using save location dialog picker or direct download fallback.
   * @param {Blob|string|ArrayBuffer} content - Content to save
   * @param {string} suggestedName - Suggested default filename (e.g., 'export.csv')
   * @param {Array<{description: string, accept: Object}>} [types] - Optional File System Access API picker file types filter
   * @param {{startIn?: FileSystemHandle|string}} [options] - Optional picker options (e.g., startIn to open in the source file's folder)
   * @returns {Promise<boolean>} True if saved or initiated fallback, false if cancelled by user
   */
  async saveFile(content, suggestedName, types, options = {}) {
    const format = this.getFormatInfo(suggestedName);
    const blob = this._toBlob(content, format);

    if (!types || types.length === 0) {
      types = [
        {
          description: format.description,
          accept: { [format.mimeType]: [format.ext || '.*'] },
        },
      ];
    }

    // 1. Native OS Save As File Picker Dialog Box
    if (
      typeof window !== 'undefined' &&
      typeof window.showSaveFilePicker === 'function'
    ) {
      let handle = null;
      try {
        const pickerOptions = {
          suggestedName: suggestedName,
          types: types,
          ...(options?.startIn ? { startIn: options.startIn } : {}),
        };
        try {
          handle = await window.showSaveFilePicker(pickerOptions);
        } catch (err) {
          const isBadHandle =
            err?.name === 'TypeError' || err?.name === 'NotFoundError';
          if (!pickerOptions.startIn || !isBadHandle) throw err;
          // Retry without startIn if the browser rejects the remembered handle
          delete pickerOptions.startIn;
          handle = await window.showSaveFilePicker(pickerOptions);
        }
      } catch (err) {
        if (err.name === 'AbortError') {
          // User explicitly cancelled the save location dialog box
          return false;
        }
        console.warn(
          'showSaveFilePicker failed or restricted, using direct download fallback:',
          err,
        );
      }

      if (handle) {
        let writable = null;
        try {
          writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return true;
        } catch (err) {
          await writable?.abort?.().catch(() => {});
          console.error('Failed to write file:', err);
          GSRNotices.report(
            `Could not save "${suggestedName}": ${err?.message || 'write failed'}`,
          );
          return false;
        }
      }
    }

    // 2. Direct download fallback
    if (typeof document !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = suggestedName;
      link.style.visibility = 'hidden';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    return true;
  },
};
