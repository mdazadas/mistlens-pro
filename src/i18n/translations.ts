import type { CameraMode, FogClassification, FogPreset, Language, ProcessingQuality, StabilizationMode } from '../types';

export interface Translations {
  appName: string;
  oneTapClear: string;
  holdCompare: string;
  original: string;
  enhanced: string;
  fogRemoval: string;
  processing: string;
  gallery: string;
  settings: string;
  editor: string;
  close: string;
  retry: string;
  save: string;
  saved: string;
  download: string;
  share: string;
  delete: string;
  restore: string;
  favorite: string;
  nativeCamera: string;
  importPhoto: string;
  openGallery: string;
  cameraUnavailable: string;
  permissionTitle: string;
  permissionHint: string;
  fogLevel: string;
  clear: string;
  light: string;
  moderate: string;
  heavy: string;
  uncertain: string;
  offlineReady: string;
  hdrAuto: string;
  hdrOff: string;
  singleDrc: string;
  bracketedHdr: string;
  noPhotos: string;
  emptyHint: string;
  allPhotos: string;
  originals: string;
  favorites: string;
  recentlyDeleted: string;
  storageUsed: string;
  resetAll: string;
  undo: string;
  redo: string;
  export: string;
  stabilization: string;
  stabilizationModes: Record<StabilizationMode, string>;
  fogLabels: Record<FogClassification, string>;
  modes: Record<CameraMode, string>;
  fogPresets: Record<FogPreset, string>;
  qualities: Record<ProcessingQuality, string>;
}

const en: Translations = {
  appName: 'MistLens Pro',
  oneTapClear: 'Clear',
  holdCompare: 'Original',
  original: 'Original',
  enhanced: 'Enhanced',
  fogRemoval: 'Fog Removal',
  processing: 'Processing',
  gallery: 'Gallery',
  settings: 'Settings',
  editor: 'Edit',
  close: 'Close',
  retry: 'Retry Camera',
  save: 'Save',
  saved: 'Saved',
  download: 'Download',
  share: 'Share',
  delete: 'Delete',
  restore: 'Restore',
  favorite: 'Favorite',
  nativeCamera: 'Native Camera',
  importPhoto: 'Import Photo',
  openGallery: 'Gallery',
  cameraUnavailable: 'Camera Unavailable',
  permissionTitle: 'Camera Access Needed',
  permissionHint:
    'Allow camera access to capture full-resolution photos offline. No data ever leaves your device.',
  fogLevel: 'Haze',
  clear: 'Clear',
  light: 'Light Haze',
  moderate: 'Moderate Haze',
  heavy: 'Heavy Haze',
  uncertain: 'Uncertain',
  offlineReady: 'Offline',
  hdrAuto: 'HDR',
  hdrOff: 'HDR Off',
  singleDrc: 'Single DRC',
  bracketedHdr: 'HDR+',
  noPhotos: 'No photos yet',
  emptyHint: 'Capture a shot or import from your device to test full-resolution dehazing.',
  allPhotos: 'All',
  originals: 'Originals',
  favorites: 'Favorites',
  recentlyDeleted: 'Deleted',
  storageUsed: 'Local Storage',
  resetAll: 'Reset All',
  undo: 'Undo',
  redo: 'Redo',
  export: 'Export',
  stabilization: 'Stabilization',
  stabilizationModes: {
    off: 'Off',
    standard: 'Standard',
    strong: 'Strong',
  },
  fogLabels: {
    clear: 'Clear',
    light: 'Light Haze',
    moderate: 'Moderate Haze',
    heavy: 'Heavy Haze',
    uncertain: 'Uncertain',
  },
  modes: {
    auto: 'AUTO',
    fog: 'FOG',
    mountain: 'MOUNTAIN',
    forest: 'FOREST',
    sunrise: 'SUNRISE',
    night: 'NIGHT',
    portrait: 'PORTRAIT',
    cinematic: 'CINEMATIC',
    ultrahd: 'ULTRA HD',
    pro: 'PRO',
    fast: 'FAST',
  },
  fogPresets: {
    off: 'Off',
    natural: 'Natural',
    light: 'Light Fog',
    medium: 'Medium',
    heavy: 'Heavy',
    extreme: 'Extreme',
    custom: 'Custom',
  },
  qualities: {
    instant: 'Instant',
    balanced: 'Balanced',
    ultra: 'Ultra',
    original: 'Original',
  },
};

const hi: Translations = {
  appName: 'MistLens Pro',
  oneTapClear: 'साफ़ करें',
  holdCompare: 'मूल',
  original: 'मूल',
  enhanced: 'बेहतर',
  fogRemoval: 'कोहरा हटाएँ',
  processing: 'प्रोसेसिंग',
  gallery: 'गैलरी',
  settings: 'सेटिंग्स',
  editor: 'एडिट',
  close: 'बंद करें',
  retry: 'कैमरा फिर खोलें',
  save: 'सेव',
  saved: 'सेव हो गया',
  download: 'डाउनलोड',
  share: 'शेयर',
  delete: 'हटाएँ',
  restore: 'वापस लाएँ',
  favorite: 'पसंदीदा',
  nativeCamera: 'नेटिव कैमरा',
  importPhoto: 'फोटो चुनें',
  openGallery: 'गैलरी',
  cameraUnavailable: 'कैमरा उपलब्ध नहीं',
  permissionTitle: 'कैमरा अनुमति आवश्यक है',
  permissionHint:
    'बिना इंटरनेट फोटो लेने के लिए कैमरा अनुमति दें। आपकी सभी फोटो केवल आपके डिवाइस में रहेंगी।',
  fogLevel: 'धुंध',
  clear: 'साफ़',
  light: 'हल्की धुंध',
  moderate: 'मध्यम धुंध',
  heavy: 'घना कोहरा',
  uncertain: 'अनिश्चित',
  offlineReady: 'ऑफ़लाइन',
  hdrAuto: 'HDR',
  hdrOff: 'HDR बंद',
  singleDrc: 'सिंगल DRC',
  bracketedHdr: 'HDR+',
  noPhotos: 'अभी कोई फोटो नहीं',
  emptyHint: 'फोटो लें या अपने डिवाइस से फोटो आयात करके कोहरा हटाएँ।',
  allPhotos: 'सभी',
  originals: 'मूल',
  favorites: 'पसंदीदा',
  recentlyDeleted: 'हटाई गई',
  storageUsed: 'लोकल स्टोरेज',
  resetAll: 'रीसेट',
  undo: 'पूर्ववत',
  redo: 'दोहराएँ',
  export: 'एक्सपोर्ट',
  stabilization: 'स्टेबिलाइज़ेशन',
  stabilizationModes: {
    off: 'बंद',
    standard: 'मानक',
    strong: 'मज़बूत',
  },
  fogLabels: {
    clear: 'साफ़',
    light: 'हल्की धुंध',
    moderate: 'मध्यम धुंध',
    heavy: 'घना कोहरा',
    uncertain: 'अनिश्चित',
  },
  modes: {
    auto: 'ऑटो',
    fog: 'कोहरा',
    mountain: 'पहाड़',
    forest: 'जंगल',
    sunrise: 'सूर्योदय',
    night: 'रात',
    portrait: 'पोर्ट्रेट',
    cinematic: 'सिनेमैटिक',
    ultrahd: 'अल्ट्रा HD',
    pro: 'प्रो',
    fast: 'तेज़',
  },
  fogPresets: {
    off: 'बंद',
    natural: 'प्राकृतिक',
    light: 'हल्का कोहरा',
    medium: 'मध्यम',
    heavy: 'घना',
    extreme: 'अत्यधिक',
    custom: 'कस्टम',
  },
  qualities: {
    instant: 'तुरंत',
    balanced: 'संतुलित',
    ultra: 'अल्ट्रा',
    original: 'मूल',
  },
};

export function getTranslations(lang: Language): Translations {
  return lang === 'hi' ? hi : en;
}
