'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'

/** Nomor sudah cukup panjang untuk dicek: 9 digit setelah awalan 0/62 (nomor seluler Indonesia). */
const looksComplete = (value: string) => value.replace(/\D/g, '').replace(/^(62|0)/, '').length >= 9

/**
 * Isi nama otomatis untuk nomor WhatsApp yang pernah bertransaksi. Nama yang sudah diketik sendiri tidak pernah ditimpa;
 * kalau pengguna mengubah nomor, nama yang terisi otomatis sebelumnya diganti atau dikosongkan sesuai nomor baru.
 * Satu nomor hanya ditanyakan sekali, dan gagal (jaringan, dibatasi) diam saja: pengguna tinggal mengisi nama sendiri.
 */
export function useKnownCustomerName(phone: string, name: string, setName: (value: string) => void) {
  const [known, setKnown] = useState('')
  const autoFilled = useRef('')
  const asked = useRef(new Map<string, string | null>())
  const nameRef = useRef(name)
  nameRef.current = name

  useEffect(() => {
    const key = phone.replace(/\D/g, '')
    if (!looksComplete(phone)) {
      setKnown('')
      return
    }
    let live = true
    const apply = (found: string | null) => {
      if (!live) return
      if (!found) {
        setKnown('')
        // Nama hasil isi otomatis milik nomor sebelumnya tidak boleh tertinggal untuk nomor lain.
        if (autoFilled.current && nameRef.current === autoFilled.current) setName('')
        autoFilled.current = ''
        return
      }
      setKnown(found)
      if (nameRef.current.trim() === '' || nameRef.current === autoFilled.current) setName(found)
      autoFilled.current = found
    }
    if (asked.current.has(key)) {
      apply(asked.current.get(key) ?? null)
      return () => { live = false }
    }
    const timer = setTimeout(() => {
      api
        .getCustomerName(phone.trim())
        .then(({ name: found }) => {
          asked.current.set(key, found)
          apply(found)
        })
        .catch(() => { if (live) setKnown('') })
    }, 500)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [phone, setName])

  return known
}
