import { readAsStringAsync } from 'expo-file-system/legacy';

/**
 * Reads a blob as base64 with React Native's own FileReader. RN's networking
 * layer serves file:// and content:// URIs itself, so this path is not subject
 * to expo-file-system's scoped permissions.
 */
async function readViaFetch(uri: string): Promise<string> {
  const res = await fetch(uri);
  const blob = await res.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(blob);
  });
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/**
 * Reads a local file URI (from document/image picker) as a base64 string.
 *
 * Expo Go on Android scopes expo-file-system to the experience's own folder,
 * while DocumentPicker copies files to the app-wide cache, so the regular read
 * fails with "Location ... isn't readable". Fall back to fetch + FileReader.
 */
export async function readFileAsBase64(uri: string): Promise<string> {
  try {
    return await readAsStringAsync(uri, { encoding: 'base64' });
  } catch (err) {
    console.warn('[file] expo-file-system could not read the file, falling back to fetch:', err);
    const b64 = await readViaFetch(uri);
    if (!b64) throw err;
    return b64;
  }
}
