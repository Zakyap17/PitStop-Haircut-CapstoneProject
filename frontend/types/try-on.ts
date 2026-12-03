/** Gaya rambut yang dipilih pelanggan di Virtual Try-On dan dilampirkan ke reservasi. */
export type TryOnChoice = {
  name: string
  barber: string
  category: string
}

export type CameraStatus = 'idle' | 'requesting' | 'active' | 'denied' | 'unsupported' | 'error'

/** Satu saran gaya dari AI: nama umum gaya dan alasan singkat kenapa cocok untuk pengguna ini. */
export type StyleSuggestion = {
  name: string
  reason: string
}

/**
 * Hasil analisa wajah dari AI: bentuk wajah, jenis rambut, dan ringkasan. Di mode analisa saja AI memberi `suggestions` (hingga 5 gaya
 * bernama umum beserta alasan, paling cocok dulu). Di mode pasang gaya di foto AI memilih `recommendedIds` dari galeri toko.
 */
export type FaceAnalysis = {
  faceShape: string
  hairType: string
  summary: string
  recommendedIds: string[]
  suggestions?: StyleSuggestion[]
}
