import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { exportAllData } from './db';
import type { Photo } from './types';

export async function shareRecords() {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable. Choose Save to folder instead.');
  const file = new File(Paths.cache, 'rosewater-export.json');
  file.create({ overwrite: true });
  file.write(exportAllData());
  await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: 'Export hair care records' });
}

/** Write the manifest last. Only announce success after reading back the files. */
export async function saveRecords(includePhotos: boolean) {
  const destination = await Directory.pickDirectoryAsync();
  const json = exportAllData();
  const folderName = `Rosewater-${Date.now()}`;
  const folder = destination.createDirectory(folderName);
  const records = JSON.parse(json) as { photos: Pick<Photo, 'id' | 'uri'>[] };
  if (includePhotos) {
    for (const photo of records.photos) {
      const bytes = await new File(photo.uri).bytes();
      // Android document provider URIs may contain opaque IDs instead of display names.
      const name = `photo-${photo.id}.jpg`;
      const copy = folder.createFile(name, 'image/jpeg');
      copy.write(bytes);
      const check = await copy.bytes();
      if (!bytes.length || check.length !== bytes.length || !check.every((v, i) => bytes[i] === v)) {
        throw new Error('A photo could not be verified. The export folder is incomplete.');
      }
      photo.uri = name;
    }
  }
  const manifest = folder.createFile('records.json', 'application/json');
  const contents = JSON.stringify({ formatVersion: 1, includePhotos, ...records }, null, 2);
  manifest.write(contents);
  if (await manifest.text() !== contents) throw new Error('Records could not be verified.');
  return folderName;
}
