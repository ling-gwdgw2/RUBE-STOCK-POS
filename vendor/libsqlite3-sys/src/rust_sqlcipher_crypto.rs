//! Pure-Rust OpenSSL 1.1 C-ABI crypto shim for SQLCipher 4.5.7.
//!
//! Eliminates external OpenSSL / Strawberry Perl / NASM build dependencies on Windows & Linux
//! while providing audited RustCrypto implementations for AES-256-CBC, HMAC-SHA1/256/512,
//! PBKDF2-HMAC-SHA1/256/512, and OS CSPRNG (`getrandom`).

use aes::Aes256;
use cipher::{BlockDecrypt, BlockEncrypt, KeyInit};
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2_hmac;
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void};
use std::ptr;
use std::slice;
use zeroize::{Zeroize, Zeroizing};

const NID_AES_256_CBC: c_int = 419;

#[derive(Clone, Copy, PartialEq, Eq)]
enum MdKind {
    Sha1,
    Sha256,
    Sha512,
}

#[repr(C)]
pub struct rube_evp_md_st {
    kind: MdKind,
}

#[repr(C)]
pub struct rube_evp_cipher_st {
    nid: c_int,
}

#[repr(C)]
pub struct rube_engine_st {
    _unused: u8,
}

#[repr(C)]
pub struct rube_evp_cipher_ctx_st {
    has_cipher: bool,
    key_set: bool,
    iv_set: bool,
    enc: c_int,
    padding: c_int,
    key: [u8; 32],
    iv: [u8; 16],
}

impl Drop for rube_evp_cipher_ctx_st {
    fn drop(&mut self) {
        self.key.zeroize();
        self.iv.zeroize();
    }
}

enum HmacState {
    Sha1(Hmac<Sha1>),
    Sha256(Hmac<Sha256>),
    Sha512(Hmac<Sha512>),
}

#[repr(C)]
pub struct rube_hmac_ctx_st {
    md_kind: Option<MdKind>,
    key: Zeroizing<Vec<u8>>,
    state: Option<HmacState>,
}

static SHA1_MD: rube_evp_md_st = rube_evp_md_st { kind: MdKind::Sha1 };
static SHA256_MD: rube_evp_md_st = rube_evp_md_st {
    kind: MdKind::Sha256,
};
static SHA512_MD: rube_evp_md_st = rube_evp_md_st {
    kind: MdKind::Sha512,
};
static AES_256_CBC_CIPHER: rube_evp_cipher_st = rube_evp_cipher_st {
    nid: NID_AES_256_CBC,
};

static PROVIDER_VERSION_CSTR: &[u8] = b"RustCrypto-SQLCipher-Provider 1.0\0";
static CIPHER_NAME_CSTR: &[u8] = b"AES-256-CBC\0";
static ERR_STR_CSTR: &[u8] = b"rustcrypto-sqlcipher\0";

#[no_mangle]
pub unsafe extern "C" fn OpenSSL_version(_kind: c_int) -> *const c_char {
    PROVIDER_VERSION_CSTR.as_ptr().cast()
}

#[no_mangle]
pub unsafe extern "C" fn ERR_get_error() -> c_ulong {
    0
}

#[no_mangle]
pub unsafe extern "C" fn ERR_error_string(_e: c_ulong, buf: *mut c_char) -> *mut c_char {
    if !buf.is_null() {
        ptr::copy_nonoverlapping(ERR_STR_CSTR.as_ptr(), buf.cast(), ERR_STR_CSTR.len());
        return buf;
    }
    ERR_STR_CSTR.as_ptr() as *mut c_char
}

#[no_mangle]
pub unsafe extern "C" fn RAND_bytes(buf: *mut u8, num: c_int) -> c_int {
    if num < 0 {
        return 0;
    }
    if num == 0 {
        return 1;
    }
    if buf.is_null() {
        return 0;
    }
    let out = slice::from_raw_parts_mut(buf, num as usize);
    if getrandom::getrandom(out).is_ok() {
        1
    } else {
        0
    }
}

#[no_mangle]
pub unsafe extern "C" fn EVP_sha1() -> *const rube_evp_md_st {
    &SHA1_MD
}

#[no_mangle]
pub unsafe extern "C" fn EVP_sha256() -> *const rube_evp_md_st {
    &SHA256_MD
}

#[no_mangle]
pub unsafe extern "C" fn EVP_sha512() -> *const rube_evp_md_st {
    &SHA512_MD
}

#[no_mangle]
pub unsafe extern "C" fn EVP_MD_size(md: *const rube_evp_md_st) -> c_int {
    if md.is_null() {
        return 0;
    }
    match (*md).kind {
        MdKind::Sha1 => 20,
        MdKind::Sha256 => 32,
        MdKind::Sha512 => 64,
    }
}

#[no_mangle]
pub unsafe extern "C" fn EVP_aes_256_cbc() -> *const rube_evp_cipher_st {
    &AES_256_CBC_CIPHER
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_nid(cipher: *const rube_evp_cipher_st) -> c_int {
    if cipher.is_null() {
        0
    } else {
        (*cipher).nid
    }
}

#[no_mangle]
pub unsafe extern "C" fn OBJ_nid2sn(n: c_int) -> *const c_char {
    if n == NID_AES_256_CBC {
        CIPHER_NAME_CSTR.as_ptr().cast()
    } else {
        b"unknown\0".as_ptr().cast()
    }
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_key_length(_cipher: *const rube_evp_cipher_st) -> c_int {
    32
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_iv_length(_cipher: *const rube_evp_cipher_st) -> c_int {
    16
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_block_size(_cipher: *const rube_evp_cipher_st) -> c_int {
    16
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_CTX_new() -> *mut rube_evp_cipher_ctx_st {
    Box::into_raw(Box::new(rube_evp_cipher_ctx_st {
        has_cipher: false,
        key_set: false,
        iv_set: false,
        enc: -1,
        padding: 1,
        key: [0u8; 32],
        iv: [0u8; 16],
    }))
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_CTX_free(c: *mut rube_evp_cipher_ctx_st) {
    if !c.is_null() {
        drop(Box::from_raw(c));
    }
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CIPHER_CTX_set_padding(
    c: *mut rube_evp_cipher_ctx_st,
    pad: c_int,
) -> c_int {
    if c.is_null() {
        return 0;
    }
    (*c).padding = pad;
    1
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CipherInit_ex(
    ctx: *mut rube_evp_cipher_ctx_st,
    cipher: *const rube_evp_cipher_st,
    _impl: *mut rube_engine_st,
    key: *const u8,
    iv: *const u8,
    enc: c_int,
) -> c_int {
    if ctx.is_null() {
        return 0;
    }
    let ctx_ref = &mut *ctx;
    if !cipher.is_null() {
        if (*cipher).nid != NID_AES_256_CBC {
            return 0;
        }
        ctx_ref.has_cipher = true;
    }
    if !ctx_ref.has_cipher {
        return 0;
    }
    if enc != -1 {
        ctx_ref.enc = enc;
    }
    if !key.is_null() {
        let key_slice = slice::from_raw_parts(key, 32);
        ctx_ref.key.copy_from_slice(key_slice);
        ctx_ref.key_set = true;
    }
    if !iv.is_null() {
        let iv_slice = slice::from_raw_parts(iv, 16);
        ctx_ref.iv.copy_from_slice(iv_slice);
        ctx_ref.iv_set = true;
    }
    1
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CipherUpdate(
    ctx: *mut rube_evp_cipher_ctx_st,
    out: *mut u8,
    outl: *mut c_int,
    in_buf: *const u8,
    inl: c_int,
) -> c_int {
    if ctx.is_null() || outl.is_null() || inl < 0 {
        return 0;
    }
    let ctx_ref = &mut *ctx;
    if !ctx_ref.has_cipher || !ctx_ref.key_set || !ctx_ref.iv_set || (ctx_ref.enc != 0 && ctx_ref.enc != 1) {
        return 0;
    }
    if inl == 0 {
        *outl = 0;
        return 1;
    }
    if out.is_null() || in_buf.is_null() {
        return 0;
    }
    let len = inl as usize;
    if len % 16 != 0 {
        return 0;
    }

    let cipher = Aes256::new((&ctx_ref.key).into());
    let mut block = [0u8; 16];
    let blocks = len / 16;

    if ctx_ref.enc == 1 {
        for i in 0..blocks {
            let offset = i * 16;
            ptr::copy_nonoverlapping(in_buf.add(offset), block.as_mut_ptr(), 16);
            for j in 0..16 {
                block[j] ^= ctx_ref.iv[j];
            }
            cipher.encrypt_block((&mut block).into());
            ctx_ref.iv.copy_from_slice(&block);
            ptr::copy_nonoverlapping(block.as_ptr(), out.add(offset), 16);
        }
    } else {
        let mut ct_block = [0u8; 16];
        for i in 0..blocks {
            let offset = i * 16;
            ptr::copy_nonoverlapping(in_buf.add(offset), ct_block.as_mut_ptr(), 16);
            block.copy_from_slice(&ct_block);
            cipher.decrypt_block((&mut block).into());
            for j in 0..16 {
                block[j] ^= ctx_ref.iv[j];
            }
            ctx_ref.iv.copy_from_slice(&ct_block);
            ptr::copy_nonoverlapping(block.as_ptr(), out.add(offset), 16);
        }
        ct_block.zeroize();
    }

    block.zeroize();
    *outl = inl;
    1
}

#[no_mangle]
pub unsafe extern "C" fn EVP_CipherFinal_ex(
    ctx: *mut rube_evp_cipher_ctx_st,
    _out: *mut u8,
    outl: *mut c_int,
) -> c_int {
    if ctx.is_null() || outl.is_null() {
        return 0;
    }
    *outl = 0;
    1
}

#[no_mangle]
pub unsafe extern "C" fn PKCS5_PBKDF2_HMAC(
    pass: *const c_char,
    passlen: c_int,
    salt: *const u8,
    saltlen: c_int,
    iter: c_int,
    digest: *const rube_evp_md_st,
    keylen: c_int,
    out: *mut u8,
) -> c_int {
    if digest.is_null() || out.is_null() || iter <= 0 || keylen < 0 || passlen < 0 || saltlen < 0 {
        return 0;
    }
    if keylen == 0 {
        return 1;
    }
    let pass_bytes = if pass.is_null() || passlen == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(pass.cast::<u8>(), passlen as usize)
    };
    let salt_bytes = if salt.is_null() || saltlen == 0 {
        &[][..]
    } else {
        slice::from_raw_parts(salt, saltlen as usize)
    };
    let out_bytes = slice::from_raw_parts_mut(out, keylen as usize);
    let rounds = iter as u32;

    match (*digest).kind {
        MdKind::Sha1 => pbkdf2_hmac::<Sha1>(pass_bytes, salt_bytes, rounds, out_bytes),
        MdKind::Sha256 => pbkdf2_hmac::<Sha256>(pass_bytes, salt_bytes, rounds, out_bytes),
        MdKind::Sha512 => pbkdf2_hmac::<Sha512>(pass_bytes, salt_bytes, rounds, out_bytes),
    }
    1
}

#[no_mangle]
pub unsafe extern "C" fn HMAC_CTX_new() -> *mut rube_hmac_ctx_st {
    Box::into_raw(Box::new(rube_hmac_ctx_st {
        md_kind: None,
        key: Zeroizing::new(Vec::new()),
        state: None,
    }))
}

#[no_mangle]
pub unsafe extern "C" fn HMAC_CTX_free(ctx: *mut rube_hmac_ctx_st) {
    if !ctx.is_null() {
        drop(Box::from_raw(ctx));
    }
}

#[no_mangle]
pub unsafe extern "C" fn HMAC_Init_ex(
    ctx: *mut rube_hmac_ctx_st,
    key: *const c_void,
    len: c_int,
    md: *const rube_evp_md_st,
    _impl: *mut rube_engine_st,
) -> c_int {
    if ctx.is_null() || len < 0 {
        return 0;
    }
    let ctx_ref = &mut *ctx;
    if !md.is_null() {
        ctx_ref.md_kind = Some((*md).kind);
    }
    let Some(kind) = ctx_ref.md_kind else {
        return 0;
    };

    if !key.is_null() {
        let key_bytes = slice::from_raw_parts(key.cast::<u8>(), len as usize);
        ctx_ref.key.zeroize();
        ctx_ref.key.extend_from_slice(key_bytes);
    }

    let state = match kind {
        MdKind::Sha1 => {
            let Ok(mac) = <Hmac<Sha1> as Mac>::new_from_slice(&ctx_ref.key) else {
                return 0;
            };
            HmacState::Sha1(mac)
        }
        MdKind::Sha256 => {
            let Ok(mac) = <Hmac<Sha256> as Mac>::new_from_slice(&ctx_ref.key) else {
                return 0;
            };
            HmacState::Sha256(mac)
        }
        MdKind::Sha512 => {
            let Ok(mac) = <Hmac<Sha512> as Mac>::new_from_slice(&ctx_ref.key) else {
                return 0;
            };
            HmacState::Sha512(mac)
        }
    };
    ctx_ref.state = Some(state);
    1
}

#[no_mangle]
pub unsafe extern "C" fn HMAC_Update(
    ctx: *mut rube_hmac_ctx_st,
    data: *const u8,
    len: usize,
) -> c_int {
    if ctx.is_null() {
        return 0;
    }
    if len == 0 {
        return 1;
    }
    if data.is_null() {
        return 0;
    }
    let bytes = slice::from_raw_parts(data, len);
    let Some(state) = (*ctx).state.as_mut() else {
        return 0;
    };
    match state {
        HmacState::Sha1(mac) => mac.update(bytes),
        HmacState::Sha256(mac) => mac.update(bytes),
        HmacState::Sha512(mac) => mac.update(bytes),
    }
    1
}

#[no_mangle]
pub unsafe extern "C" fn HMAC_Final(
    ctx: *mut rube_hmac_ctx_st,
    md: *mut u8,
    len: *mut c_uint,
) -> c_int {
    if ctx.is_null() || md.is_null() {
        return 0;
    }
    let Some(state) = (*ctx).state.take() else {
        return 0;
    };
    let out_len = match state {
        HmacState::Sha1(mac) => {
            let tag = mac.finalize().into_bytes();
            ptr::copy_nonoverlapping(tag.as_ptr(), md, tag.len());
            tag.len()
        }
        HmacState::Sha256(mac) => {
            let tag = mac.finalize().into_bytes();
            ptr::copy_nonoverlapping(tag.as_ptr(), md, tag.len());
            tag.len()
        }
        HmacState::Sha512(mac) => {
            let tag = mac.finalize().into_bytes();
            ptr::copy_nonoverlapping(tag.as_ptr(), md, tag.len());
            tag.len()
        }
    };
    if !len.is_null() {
        *len = out_len as c_uint;
    }
    1
}
