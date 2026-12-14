export const ROLES = Object.freeze({
  PEMINJAM: "Peminjam",
  TENDIK: "Tendik",
  KADEP: "Kadep",
});

const { PEMINJAM, TENDIK, KADEP } = ROLES;
const SEMUA = [PEMINJAM, TENDIK, KADEP];

export const ACCESS = Object.freeze({
  lihatBarang: SEMUA,
  kelolaBarang: [TENDIK],
  kelolaKategori: [TENDIK],

  ajukanPeminjaman: [PEMINJAM],
  lihatPengajuanSendiri: [PEMINJAM],
  lihatSemuaPengajuan: [TENDIK, KADEP],
  approvalPeminjaman: [KADEP],
  serahTerimaBarang: [TENDIK],
  cekPengembalian: [TENDIK],

  kelolaAkun: [TENDIK],

  lihatPoinSendiri: [PEMINJAM],
  aturPoinReward: [KADEP],

  kelolaProfilSendiri: SEMUA,

  lihatLaporan: [TENDIK, KADEP],
  lihatAuditLog: [TENDIK, KADEP],
});
