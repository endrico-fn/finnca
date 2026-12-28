//! Custom `SQLite` VFS that reserves physical bytes `0..64` for the self-describing Finnca header.
//!
//! `SQLCipher`'s native `cipher_plaintext_header_size = 64` mode copies bytes `0..64` directly into
//! `SQLite`'s page-1 B-tree header buffer and overwrites them on page-1 writes, which rejects any
//! non-`"SQLite format 3\0"` magic with `SQLITE_NOTADB`. Mapping main-database offsets by `+64` in
//! this wrapper VFS keeps physical bytes `0..64` completely untouched across writes, WAL
//! checkpoints, vacuums, and `sqlcipher_export` rekeys while leaving zero plaintext `SQLite` bytes
//! anywhere in the `.finnca` file.

use std::ffi::{CStr, c_char, c_int, c_void};
use std::ptr;
use std::sync::OnceLock;

use finnca_core::FinncaError;
use rusqlite::ffi;

use crate::crypto::VAULT_HEADER_SIZE;

pub(crate) const VFS_NAME: &str = "finnca_vfs";
const VFS_NAME_CSTR: &CStr = c"finnca_vfs";
const HEADER_OFFSET: ffi::sqlite3_int64 = 64;
const _: () = assert!(VAULT_HEADER_SIZE == 64);

static REGISTRATION: OnceLock<Result<(), String>> = OnceLock::new();

#[repr(transparent)]
struct SyncIoMethods(ffi::sqlite3_io_methods);

// SAFETY: `sqlite3_io_methods` contains only plain integers and stateless C function pointers.
unsafe impl Sync for SyncIoMethods {}

#[repr(C, align(16))]
#[derive(Clone, Copy)]
struct AlignedBlock([u8; 16]);

#[repr(C)]
struct OffsetFile {
    base: ffi::sqlite3_file,
    shift: ffi::sqlite3_int64,
    inner: *mut ffi::sqlite3_file,
    inner_storage: *mut [AlignedBlock],
}

static IO_METHODS_V1: SyncIoMethods = SyncIoMethods(ffi::sqlite3_io_methods {
    iVersion: 1,
    xClose: Some(io_close),
    xRead: Some(io_read),
    xWrite: Some(io_write),
    xTruncate: Some(io_truncate),
    xSync: Some(io_sync),
    xFileSize: Some(io_file_size),
    xLock: Some(io_lock),
    xUnlock: Some(io_unlock),
    xCheckReservedLock: Some(io_check_reserved_lock),
    xFileControl: Some(io_file_control),
    xSectorSize: Some(io_sector_size),
    xDeviceCharacteristics: Some(io_device_characteristics),
    xShmMap: None,
    xShmLock: None,
    xShmBarrier: None,
    xShmUnmap: None,
    xFetch: None,
    xUnfetch: None,
});

static IO_METHODS_V2: SyncIoMethods = SyncIoMethods(ffi::sqlite3_io_methods {
    iVersion: 2,
    xClose: Some(io_close),
    xRead: Some(io_read),
    xWrite: Some(io_write),
    xTruncate: Some(io_truncate),
    xSync: Some(io_sync),
    xFileSize: Some(io_file_size),
    xLock: Some(io_lock),
    xUnlock: Some(io_unlock),
    xCheckReservedLock: Some(io_check_reserved_lock),
    xFileControl: Some(io_file_control),
    xSectorSize: Some(io_sector_size),
    xDeviceCharacteristics: Some(io_device_characteristics),
    xShmMap: Some(io_shm_map),
    xShmLock: Some(io_shm_lock),
    xShmBarrier: Some(io_shm_barrier),
    xShmUnmap: Some(io_shm_unmap),
    xFetch: None,
    xUnfetch: None,
});

/// Registers the `finnca_vfs` wrapper once per process without altering the global default VFS.
pub(crate) fn ensure_registered() -> Result<(), FinncaError> {
    let result = REGISTRATION.get_or_init(register_vfs_once);
    match result {
        Ok(()) => Ok(()),
        Err(message) => Err(FinncaError::StorageError {
            message: message.clone(),
        }),
    }
}

fn register_vfs_once() -> Result<(), String> {
    // SAFETY: `sqlite3_initialize` is thread-safe and idempotent.
    let init_rc = unsafe { ffi::sqlite3_initialize() };
    if init_rc != ffi::SQLITE_OK {
        return Err(format!("sqlite3_initialize failed with code {init_rc}"));
    }

    // SAFETY: After initialization, `sqlite3_vfs_find(NULL)` returns the platform default VFS.
    let base_vfs = unsafe { ffi::sqlite3_vfs_find(ptr::null()) };
    if base_vfs.is_null() {
        return Err("default SQLite VFS is unavailable".to_string());
    }

    // SAFETY: `base_vfs` points to SQLite's static default VFS descriptor.
    let base = unsafe { &*base_vfs };
    if base.szOsFile <= 0 {
        return Err(format!("invalid default VFS szOsFile: {}", base.szOsFile));
    }

    let sz_os_file = c_int::try_from(size_of::<OffsetFile>())
        .map_err(|err| format!("OffsetFile exceeds c_int bounds: {err}"))?;

    let vfs = Box::new(ffi::sqlite3_vfs {
        iVersion: base.iVersion.min(3),
        szOsFile: sz_os_file,
        mxPathname: base.mxPathname,
        pNext: ptr::null_mut(),
        zName: VFS_NAME_CSTR.as_ptr(),
        pAppData: base_vfs.cast::<c_void>(),
        xOpen: Some(vfs_open),
        xDelete: base.xDelete.map(|_| vfs_delete as _),
        xAccess: base.xAccess.map(|_| vfs_access as _),
        xFullPathname: base.xFullPathname.map(|_| vfs_full_pathname as _),
        xDlOpen: base.xDlOpen.map(|_| vfs_dl_open as _),
        xDlError: base.xDlError.map(|_| vfs_dl_error as _),
        xDlSym: base.xDlSym.map(|_| vfs_dl_sym as _),
        xDlClose: base.xDlClose.map(|_| vfs_dl_close as _),
        xRandomness: base.xRandomness.map(|_| vfs_randomness as _),
        xSleep: base.xSleep.map(|_| vfs_sleep as _),
        xCurrentTime: base.xCurrentTime.map(|_| vfs_current_time as _),
        xGetLastError: base.xGetLastError.map(|_| vfs_get_last_error as _),
        xCurrentTimeInt64: base.xCurrentTimeInt64.map(|_| vfs_current_time_int64 as _),
        xSetSystemCall: base.xSetSystemCall.map(|_| vfs_set_system_call as _),
        xGetSystemCall: base.xGetSystemCall.map(|_| vfs_get_system_call as _),
        xNextSystemCall: base.xNextSystemCall.map(|_| vfs_next_system_call as _),
    });

    let raw_vfs = Box::into_raw(vfs);
    // SAFETY: `raw_vfs` stays leaked for the lifetime of the process when registered with SQLite.
    let rc = unsafe { ffi::sqlite3_vfs_register(raw_vfs, 0) };
    if rc != ffi::SQLITE_OK {
        // SAFETY: Registration failed, so SQLite did not retain `raw_vfs`.
        drop(unsafe { Box::from_raw(raw_vfs) });
        return Err(format!("sqlite3_vfs_register failed with code {rc}"));
    }

    Ok(())
}

/// # Safety
/// `p_vfs` must be a valid pointer to the registered `finnca_vfs`.
unsafe fn base_vfs_from(p_vfs: *mut ffi::sqlite3_vfs) -> Option<*mut ffi::sqlite3_vfs> {
    if p_vfs.is_null() {
        return None;
    }
    // SAFETY: Caller guarantees `p_vfs` is valid; `pAppData` stores the non-null default VFS.
    let base = unsafe { (*p_vfs).pAppData.cast::<ffi::sqlite3_vfs>() };
    (!base.is_null()).then_some(base)
}

/// # Safety
/// `p_file` must point to a valid opened `OffsetFile`.
unsafe fn offset_file_parts<'a>(
    p_file: *mut ffi::sqlite3_file,
) -> Option<(
    &'a OffsetFile,
    *mut ffi::sqlite3_file,
    &'a ffi::sqlite3_io_methods,
)> {
    if p_file.is_null() {
        return None;
    }
    // SAFETY: `OffsetFile` begins with `base: sqlite3_file`.
    let wrapper = unsafe { &*p_file.cast::<OffsetFile>() };
    if wrapper.inner.is_null() {
        return None;
    }
    // SAFETY: `wrapper.inner` was initialized by `base_vfs.xOpen`.
    let inner_methods = unsafe { (*wrapper.inner).pMethods };
    if inner_methods.is_null() {
        return None;
    }
    // SAFETY: `inner_methods` points to the static VFS methods table of the underlying VFS.
    Some((wrapper, wrapper.inner, unsafe { &*inner_methods }))
}

unsafe extern "C" fn vfs_open(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: ffi::sqlite3_filename,
    p_file: *mut ffi::sqlite3_file,
    flags: c_int,
    p_out_flags: *mut c_int,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_MISUSE;
    };
    if p_file.is_null() {
        return ffi::SQLITE_MISUSE;
    }

    let wrapper = p_file.cast::<OffsetFile>();
    // SAFETY: `p_file` has size `szOsFile == size_of::<OffsetFile>()` allocated by SQLite.
    unsafe {
        (*wrapper).base.pMethods = ptr::null();
        (*wrapper).shift = 0;
        (*wrapper).inner = ptr::null_mut();
        (*wrapper).inner_storage =
            ptr::slice_from_raw_parts_mut(ptr::NonNull::dangling().as_ptr(), 0);
    }

    // SAFETY: `base_vfs` is valid and `szOsFile > 0` was checked during registration.
    let base_ref = unsafe { &*base_vfs };
    let Some(base_open) = base_ref.xOpen else {
        return ffi::SQLITE_ERROR;
    };
    let Ok(inner_size) = usize::try_from(base_ref.szOsFile) else {
        return ffi::SQLITE_ERROR;
    };
    let block_count = inner_size.div_ceil(size_of::<AlignedBlock>());
    if block_count == 0 {
        return ffi::SQLITE_ERROR;
    }

    let boxed_slice = vec![AlignedBlock([0_u8; 16]); block_count].into_boxed_slice();
    let raw_blocks = Box::into_raw(boxed_slice);
    let inner_ptr = raw_blocks.cast::<ffi::sqlite3_file>();

    // SAFETY: All pointers are valid; `inner_ptr` owns `block_count * 16 >= inner_size` zeroed bytes.
    let rc = unsafe { base_open(base_vfs, z_name, inner_ptr, flags, p_out_flags) };
    if rc != ffi::SQLITE_OK {
        // SAFETY: If `base_open` populated `pMethods`, SQLite expects `xClose` before freeing.
        unsafe {
            let methods = (*inner_ptr).pMethods;
            if !methods.is_null()
                && let Some(close_fn) = (*methods).xClose
            {
                let _ = close_fn(inner_ptr);
            }
            drop(Box::from_raw(raw_blocks));
        }
        return rc;
    }

    // SAFETY: On `SQLITE_OK`, `base_open` initialized `inner_ptr.pMethods`.
    let inner_methods = unsafe { (*inner_ptr).pMethods };
    if inner_methods.is_null() {
        // SAFETY: Free unused allocation when underlying VFS left `pMethods` null.
        unsafe { drop(Box::from_raw(raw_blocks)) };
        return ffi::SQLITE_CANTOPEN;
    }

    // SAFETY: `inner_methods` is valid for the opened file.
    let inner_methods_ref = unsafe { &*inner_methods };
    let methods = if inner_methods_ref.iVersion >= 2 && inner_methods_ref.xShmMap.is_some() {
        &raw const IO_METHODS_V2.0
    } else {
        &raw const IO_METHODS_V1.0
    };

    let shift = if (flags & ffi::SQLITE_OPEN_MAIN_DB) != 0
        && !z_name.is_null()
        // SAFETY: `z_name` is a non-null NUL-terminated C string passed by SQLite.
        && unsafe { *z_name != 0 }
    {
        HEADER_OFFSET
    } else {
        0
    };

    // SAFETY: `wrapper` is uniquely owned here before returning `SQLITE_OK` to SQLite.
    unsafe {
        (*wrapper).base.pMethods = methods;
        (*wrapper).shift = shift;
        (*wrapper).inner = inner_ptr;
        (*wrapper).inner_storage = raw_blocks;
    }

    ffi::SQLITE_OK
}

unsafe extern "C" fn io_close(p_file: *mut ffi::sqlite3_file) -> c_int {
    if p_file.is_null() {
        return ffi::SQLITE_OK;
    }
    let wrapper = p_file.cast::<OffsetFile>();
    // SAFETY: `wrapper` points to an `OffsetFile` initialized in `vfs_open`.
    let (inner, storage) = unsafe {
        let inner = (*wrapper).inner;
        let storage = (*wrapper).inner_storage;
        (*wrapper).base.pMethods = ptr::null();
        (*wrapper).inner = ptr::null_mut();
        (*wrapper).inner_storage =
            ptr::slice_from_raw_parts_mut(ptr::NonNull::dangling().as_ptr(), 0);
        (inner, storage)
    };
    if inner.is_null() {
        return ffi::SQLITE_OK;
    }

    // SAFETY: `inner` and `storage` were allocated together via `Box::into_raw` in `vfs_open`.
    unsafe {
        let rc = if !(*inner).pMethods.is_null()
            && let Some(close_fn) = (*(*inner).pMethods).xClose
        {
            close_fn(inner)
        } else {
            ffi::SQLITE_OK
        };
        drop(Box::from_raw(storage));
        rc
    }
}

unsafe extern "C" fn io_read(
    p_file: *mut ffi::sqlite3_file,
    z_buf: *mut c_void,
    i_amt: c_int,
    i_ofst: ffi::sqlite3_int64,
) -> c_int {
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_READ;
    };
    let Some(read_fn) = methods.xRead else {
        return ffi::SQLITE_IOERR_READ;
    };
    if i_ofst < 0 {
        return ffi::SQLITE_IOERR_READ;
    }
    let Some(shifted) = i_ofst.checked_add(wrapper.shift) else {
        return ffi::SQLITE_IOERR_READ;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { read_fn(inner, z_buf, i_amt, shifted) }
}

unsafe extern "C" fn io_write(
    p_file: *mut ffi::sqlite3_file,
    z_buf: *const c_void,
    i_amt: c_int,
    i_ofst: ffi::sqlite3_int64,
) -> c_int {
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_WRITE;
    };
    let Some(write_fn) = methods.xWrite else {
        return ffi::SQLITE_IOERR_WRITE;
    };
    if i_ofst < 0 {
        return ffi::SQLITE_IOERR_WRITE;
    }
    let Some(shifted) = i_ofst.checked_add(wrapper.shift) else {
        return ffi::SQLITE_IOERR_WRITE;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { write_fn(inner, z_buf, i_amt, shifted) }
}

unsafe extern "C" fn io_truncate(
    p_file: *mut ffi::sqlite3_file,
    size: ffi::sqlite3_int64,
) -> c_int {
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_TRUNCATE;
    };
    let Some(truncate_fn) = methods.xTruncate else {
        return ffi::SQLITE_IOERR_TRUNCATE;
    };
    if size < 0 {
        return ffi::SQLITE_IOERR_TRUNCATE;
    }
    let Some(shifted) = size.checked_add(wrapper.shift) else {
        return ffi::SQLITE_IOERR_TRUNCATE;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { truncate_fn(inner, shifted) }
}

unsafe extern "C" fn io_sync(p_file: *mut ffi::sqlite3_file, flags: c_int) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_FSYNC;
    };
    let Some(sync_fn) = methods.xSync else {
        return ffi::SQLITE_OK;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { sync_fn(inner, flags) }
}

unsafe extern "C" fn io_file_size(
    p_file: *mut ffi::sqlite3_file,
    p_size: *mut ffi::sqlite3_int64,
) -> c_int {
    if p_size.is_null() {
        return ffi::SQLITE_MISUSE;
    }
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_FSTAT;
    };
    let Some(file_size_fn) = methods.xFileSize else {
        return ffi::SQLITE_IOERR_FSTAT;
    };
    let mut raw_size: ffi::sqlite3_int64 = 0;
    // SAFETY: `raw_size` is stack-allocated and valid for writing.
    let rc = unsafe { file_size_fn(inner, &raw mut raw_size) };
    if rc == ffi::SQLITE_OK {
        // SAFETY: `p_size` was checked for null above.
        unsafe {
            *p_size = if raw_size > wrapper.shift {
                raw_size - wrapper.shift
            } else {
                0
            };
        }
    }
    rc
}

unsafe extern "C" fn io_lock(p_file: *mut ffi::sqlite3_file, lock: c_int) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_LOCK;
    };
    let Some(lock_fn) = methods.xLock else {
        return ffi::SQLITE_OK;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { lock_fn(inner, lock) }
}

unsafe extern "C" fn io_unlock(p_file: *mut ffi::sqlite3_file, lock: c_int) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_UNLOCK;
    };
    let Some(unlock_fn) = methods.xUnlock else {
        return ffi::SQLITE_OK;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { unlock_fn(inner, lock) }
}

unsafe extern "C" fn io_check_reserved_lock(
    p_file: *mut ffi::sqlite3_file,
    p_res_out: *mut c_int,
) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_CHECKRESERVEDLOCK;
    };
    let Some(check_fn) = methods.xCheckReservedLock else {
        return ffi::SQLITE_IOERR_CHECKRESERVEDLOCK;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { check_fn(inner, p_res_out) }
}

unsafe extern "C" fn io_file_control(
    p_file: *mut ffi::sqlite3_file,
    op: c_int,
    p_arg: *mut c_void,
) -> c_int {
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_NOTFOUND;
    };
    if wrapper.shift > 0 && op == ffi::SQLITE_FCNTL_MMAP_SIZE {
        if !p_arg.is_null() {
            // SAFETY: SQLite passes `*mut sqlite3_int64` for `SQLITE_FCNTL_MMAP_SIZE`.
            unsafe { *p_arg.cast::<ffi::sqlite3_int64>() = 0 };
        }
        return ffi::SQLITE_OK;
    }

    let Some(fcntl_fn) = methods.xFileControl else {
        return ffi::SQLITE_NOTFOUND;
    };
    if wrapper.shift > 0 && op == ffi::SQLITE_FCNTL_SIZE_HINT && !p_arg.is_null() {
        // SAFETY: SQLite passes `*mut sqlite3_int64` for `SQLITE_FCNTL_SIZE_HINT`.
        let mut adjusted =
            unsafe { *p_arg.cast::<ffi::sqlite3_int64>() }.saturating_add(wrapper.shift);
        // SAFETY: Forwarding adjusted size hint to underlying `xFileControl`.
        return unsafe { fcntl_fn(inner, op, (&raw mut adjusted).cast::<c_void>()) };
    }

    // SAFETY: Delegating unhandled file-control opcodes to underlying `sqlite3_file`.
    unsafe { fcntl_fn(inner, op, p_arg) }
}

unsafe extern "C" fn io_sector_size(p_file: *mut ffi::sqlite3_file) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return 4096;
    };
    let Some(sector_fn) = methods.xSectorSize else {
        return 4096;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    unsafe { sector_fn(inner) }
}

unsafe extern "C" fn io_device_characteristics(p_file: *mut ffi::sqlite3_file) -> c_int {
    let Some((wrapper, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return 0;
    };
    let Some(chars_fn) = methods.xDeviceCharacteristics else {
        return 0;
    };
    // SAFETY: Delegating directly to the opened underlying `sqlite3_file`.
    let raw = unsafe { chars_fn(inner) };
    if wrapper.shift > 0 {
        // Because the 64-byte vault header shifts every SQLite page across physical disk sector
        // boundaries, atomic-write and powersafe-overwrite guarantees do not hold.
        const UNSAFE_SHIFTED_CAPS: c_int = ffi::SQLITE_IOCAP_ATOMIC
            | ffi::SQLITE_IOCAP_ATOMIC512
            | ffi::SQLITE_IOCAP_ATOMIC1K
            | ffi::SQLITE_IOCAP_ATOMIC2K
            | ffi::SQLITE_IOCAP_ATOMIC4K
            | ffi::SQLITE_IOCAP_ATOMIC8K
            | ffi::SQLITE_IOCAP_ATOMIC16K
            | ffi::SQLITE_IOCAP_ATOMIC32K
            | ffi::SQLITE_IOCAP_ATOMIC64K
            | ffi::SQLITE_IOCAP_BATCH_ATOMIC
            | ffi::SQLITE_IOCAP_POWERSAFE_OVERWRITE;
        raw & !UNSAFE_SHIFTED_CAPS
    } else {
        raw
    }
}

unsafe extern "C" fn io_shm_map(
    p_file: *mut ffi::sqlite3_file,
    i_pg: c_int,
    pgsz: c_int,
    is_write: c_int,
    pp: *mut *mut c_void,
) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_SHMMAP;
    };
    let Some(shm_map) = methods.xShmMap else {
        return ffi::SQLITE_IOERR_SHMMAP;
    };
    // SAFETY: Delegating WAL shared-memory mapping directly to underlying `sqlite3_file`.
    unsafe { shm_map(inner, i_pg, pgsz, is_write, pp) }
}

unsafe extern "C" fn io_shm_lock(
    p_file: *mut ffi::sqlite3_file,
    offset: c_int,
    n: c_int,
    flags: c_int,
) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_SHMLOCK;
    };
    let Some(shm_lock) = methods.xShmLock else {
        return ffi::SQLITE_IOERR_SHMLOCK;
    };
    // SAFETY: Delegating WAL shared-memory lock directly to underlying `sqlite3_file`.
    unsafe { shm_lock(inner, offset, n, flags) }
}

unsafe extern "C" fn io_shm_barrier(p_file: *mut ffi::sqlite3_file) {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return;
    };
    if let Some(shm_barrier) = methods.xShmBarrier {
        // SAFETY: Delegating memory barrier directly to underlying `sqlite3_file`.
        unsafe { shm_barrier(inner) };
    }
}

unsafe extern "C" fn io_shm_unmap(p_file: *mut ffi::sqlite3_file, delete_flag: c_int) -> c_int {
    let Some((_, inner, methods)) = (unsafe { offset_file_parts(p_file) }) else {
        return ffi::SQLITE_IOERR_CLOSE;
    };
    let Some(shm_unmap) = methods.xShmUnmap else {
        return ffi::SQLITE_OK;
    };
    // SAFETY: Delegating WAL shared-memory unmap directly to underlying `sqlite3_file`.
    unsafe { shm_unmap(inner, delete_flag) }
}

unsafe extern "C" fn vfs_delete(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
    sync_dir: c_int,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(delete_fn) = (unsafe { (*base_vfs).xDelete }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { delete_fn(base_vfs, z_name, sync_dir) }
}

unsafe extern "C" fn vfs_access(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
    flags: c_int,
    p_res_out: *mut c_int,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(access_fn) = (unsafe { (*base_vfs).xAccess }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { access_fn(base_vfs, z_name, flags, p_res_out) }
}

unsafe extern "C" fn vfs_full_pathname(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
    n_out: c_int,
    z_out: *mut c_char,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(full_fn) = (unsafe { (*base_vfs).xFullPathname }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { full_fn(base_vfs, z_name, n_out, z_out) }
}

unsafe extern "C" fn vfs_dl_open(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_filename: *const c_char,
) -> *mut c_void {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ptr::null_mut();
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(dl_open) = (unsafe { (*base_vfs).xDlOpen }) else {
        return ptr::null_mut();
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { dl_open(base_vfs, z_filename) }
}

unsafe extern "C" fn vfs_dl_error(
    p_vfs: *mut ffi::sqlite3_vfs,
    n_byte: c_int,
    z_err_msg: *mut c_char,
) {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    if let Some(dl_err) = unsafe { (*base_vfs).xDlError } {
        // SAFETY: Forwarding call with `base_vfs` as first parameter.
        unsafe { dl_err(base_vfs, n_byte, z_err_msg) };
    }
}

unsafe extern "C" fn vfs_dl_sym(
    p_vfs: *mut ffi::sqlite3_vfs,
    p_handle: *mut c_void,
    z_symbol: *const c_char,
) -> Option<unsafe extern "C" fn(*mut ffi::sqlite3_vfs, *mut c_void, *const c_char)> {
    let base_vfs = unsafe { base_vfs_from(p_vfs) }?;
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let dl_sym = unsafe { (*base_vfs).xDlSym }?;
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { dl_sym(base_vfs, p_handle, z_symbol) }
}

unsafe extern "C" fn vfs_dl_close(p_vfs: *mut ffi::sqlite3_vfs, p_handle: *mut c_void) {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    if let Some(dl_close) = unsafe { (*base_vfs).xDlClose } {
        // SAFETY: Forwarding call with `base_vfs` as first parameter.
        unsafe { dl_close(base_vfs, p_handle) };
    }
}

unsafe extern "C" fn vfs_randomness(
    p_vfs: *mut ffi::sqlite3_vfs,
    n_byte: c_int,
    z_out: *mut c_char,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return 0;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(rand_fn) = (unsafe { (*base_vfs).xRandomness }) else {
        return 0;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { rand_fn(base_vfs, n_byte, z_out) }
}

unsafe extern "C" fn vfs_sleep(p_vfs: *mut ffi::sqlite3_vfs, microseconds: c_int) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return 0;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(sleep_fn) = (unsafe { (*base_vfs).xSleep }) else {
        return 0;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { sleep_fn(base_vfs, microseconds) }
}

unsafe extern "C" fn vfs_current_time(p_vfs: *mut ffi::sqlite3_vfs, pr_now: *mut f64) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(time_fn) = (unsafe { (*base_vfs).xCurrentTime }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { time_fn(base_vfs, pr_now) }
}

unsafe extern "C" fn vfs_get_last_error(
    p_vfs: *mut ffi::sqlite3_vfs,
    n_buf: c_int,
    z_buf: *mut c_char,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return 0;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(err_fn) = (unsafe { (*base_vfs).xGetLastError }) else {
        return 0;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { err_fn(base_vfs, n_buf, z_buf) }
}

unsafe extern "C" fn vfs_current_time_int64(
    p_vfs: *mut ffi::sqlite3_vfs,
    pi_now: *mut ffi::sqlite3_int64,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(time_fn) = (unsafe { (*base_vfs).xCurrentTimeInt64 }) else {
        return ffi::SQLITE_ERROR;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { time_fn(base_vfs, pi_now) }
}

unsafe extern "C" fn vfs_set_system_call(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
    p_new_func: ffi::sqlite3_syscall_ptr,
) -> c_int {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ffi::SQLITE_NOTFOUND;
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(set_fn) = (unsafe { (*base_vfs).xSetSystemCall }) else {
        return ffi::SQLITE_NOTFOUND;
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { set_fn(base_vfs, z_name, p_new_func) }
}

unsafe extern "C" fn vfs_get_system_call(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
) -> ffi::sqlite3_syscall_ptr {
    let base_vfs = unsafe { base_vfs_from(p_vfs) }?;
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let get_fn = unsafe { (*base_vfs).xGetSystemCall }?;
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { get_fn(base_vfs, z_name) }
}

unsafe extern "C" fn vfs_next_system_call(
    p_vfs: *mut ffi::sqlite3_vfs,
    z_name: *const c_char,
) -> *const c_char {
    let Some(base_vfs) = (unsafe { base_vfs_from(p_vfs) }) else {
        return ptr::null();
    };
    // SAFETY: `base_vfs` points to the registered platform default VFS.
    let Some(next_fn) = (unsafe { (*base_vfs).xNextSystemCall }) else {
        return ptr::null();
    };
    // SAFETY: Forwarding call with `base_vfs` as first parameter.
    unsafe { next_fn(base_vfs, z_name) }
}
