//! Pure decision for securing the machine dir: may an existing object be
//! adopted (its DACL rewritten), or must the install refuse? Platform-neutral
//! so it is unit-tested everywhere; the Windows handle code in `acl.rs`
//! gathers the facts and acts on the verdict.

use std::path::Path;

/// Who owns an object, reduced to what matters for trust.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OwnerKind {
    System,
    Administrators,
    Other,
}

/// Facts about an object, read through a handle opened without following
/// reparse points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ObjectFacts {
    pub owner: OwnerKind,
    pub is_reparse: bool,
    pub is_dir: bool,
    pub links: u32,
}

/// `Ok(())` when the object may be adopted, else the message to show the admin.
pub fn check_object(path: &Path, f: &ObjectFacts) -> Result<(), String> {
    let p = path.display();
    if f.is_reparse {
        return Err(format!(
            "{p} is a junction or symbolic link; delete it and run the installer again"
        ));
    }
    if f.owner == OwnerKind::Other {
        return Err(format!(
            "{p} is not owned by Administrators/SYSTEM; delete it and run the installer again"
        ));
    }
    if !f.is_dir && f.links > 1 {
        return Err(format!(
            "{p} has more than one hard link; delete it and run the installer again"
        ));
    }
    Ok(())
}

/// One DACL entry, reduced to what the adoption check needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ace {
    /// Trustee, reusing the owner classification (SYSTEM / Administrators / anyone else).
    pub sid: OwnerKind,
    pub mask: u32,
    /// Applies only to children, not to the dir itself.
    pub inherit_only: bool,
    /// An access-denied entry (never widens access).
    pub deny: bool,
}

/// Rights that let a holder change the dir, its contents or its security:
/// FILE_WRITE_DATA/ADD_FILE, FILE_APPEND_DATA/ADD_SUBDIRECTORY, FILE_WRITE_EA,
/// FILE_DELETE_CHILD, FILE_WRITE_ATTRIBUTES, DELETE, WRITE_DAC, WRITE_OWNER,
/// GENERIC_WRITE, GENERIC_ALL, plus MAXIMUM_ALLOWED (when unsure, refuse).
pub const WRITE_LIKE_RIGHTS: u32 = 0x0000_0002
    | 0x0000_0004
    | 0x0000_0010
    | 0x0000_0040
    | 0x0000_0100
    | 0x0001_0000
    | 0x0004_0000
    | 0x0008_0000
    | 0x4000_0000
    | 0x1000_0000
    | 0x0200_0000;

/// May an existing dir be adopted? Only if no one but SYSTEM/Administrators
/// is allowed any write-like right on the dir itself. `None` = NULL DACL
/// (everyone has full access) → no.
pub fn dacl_is_admin_only(aces: Option<&[Ace]>) -> bool {
    let Some(aces) = aces else { return false };
    !aces.iter().any(|a| {
        !a.deny && !a.inherit_only && a.sid == OwnerKind::Other && a.mask & WRITE_LIKE_RIGHTS != 0
    })
}

/// Message when an existing dir's DACL lets non-administrators write.
pub fn loose_dacl_message(path: &Path) -> String {
    format!(
        "{} grants write access to non-administrators; delete it and run the installer again",
        path.display()
    )
}

/// Identity of a file-system object: volume serial number + file index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileId {
    pub volume: u32,
    pub index: u64,
}

/// The object now at `path` must be the one we hold a handle to (nobody
/// swapped the dir for another dir or a junction after we locked it).
pub fn check_same_object(path: &Path, held: FileId, now: FileId) -> Result<(), String> {
    if held == now {
        Ok(())
    } else {
        Err(format!(
            "{} was replaced by another object while it was being secured; delete it and run the installer again",
            path.display()
        ))
    }
}

/// Opening the dir without FILE_SHARE_DELETE failed with a sharing violation:
/// someone holds it open with delete access and could rename it away.
pub fn held_open_message(path: &Path) -> String {
    format!(
        "{} is held open by another process with delete access; close that process (or restart Windows) and run the installer again",
        path.display()
    )
}

/// Message for an object Administrators cannot even open (its owner denied
/// them access): treated like an untrusted owner.
pub fn inaccessible_message(path: &Path) -> String {
    format!(
        "{} is not owned by Administrators/SYSTEM (access denied); delete it and run the installer again",
        path.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(owner: OwnerKind, is_reparse: bool, is_dir: bool, links: u32) -> ObjectFacts {
        ObjectFacts { owner, is_reparse, is_dir, links }
    }
    const P: &str = "C:/ProgramData/PeerDesk";

    #[test]
    fn untrusted_owner_is_refused() {
        let e = check_object(Path::new(P), &facts(OwnerKind::Other, false, true, 1)).unwrap_err();
        assert!(e.contains(P));
        assert!(e.contains("not owned by Administrators/SYSTEM"));
        assert!(e.contains("delete it and run the installer again"));
    }

    #[test]
    fn reparse_point_is_refused_even_if_admin_owned() {
        let e = check_object(Path::new(P), &facts(OwnerKind::Administrators, true, true, 1))
            .unwrap_err();
        assert!(e.contains("junction or symbolic link"));
        assert!(e.contains("delete it and run the installer again"));
    }

    #[test]
    fn hardlinked_file_is_refused() {
        let e = check_object(Path::new(P), &facts(OwnerKind::System, false, false, 2)).unwrap_err();
        assert!(e.contains("hard link"));
    }

    #[test]
    fn same_object_ok_and_swapped_object_refused() {
        let a = FileId { volume: 7, index: 42 };
        assert_eq!(check_same_object(Path::new(P), a, a), Ok(()));
        let other_index = FileId { volume: 7, index: 43 };
        let other_volume = FileId { volume: 8, index: 42 };
        for b in [other_index, other_volume] {
            let e = check_same_object(Path::new(P), a, b).unwrap_err();
            assert!(e.contains(P));
            assert!(e.contains("replaced"));
        }
    }

    fn ace(sid: OwnerKind, mask: u32) -> Ace {
        Ace { sid, mask, inherit_only: false, deny: false }
    }
    const FULL: u32 = 0x001F_01FF; // FILE_ALL_ACCESS
    const RX: u32 = 0x0012_00A9; // read & execute
    const MODIFY: u32 = 0x0013_01BF;

    #[test]
    fn dacl_users_full_is_refused() {
        let a = [ace(OwnerKind::System, FULL), ace(OwnerKind::Administrators, FULL), ace(OwnerKind::Other, FULL)];
        assert!(!dacl_is_admin_only(Some(&a)));
    }

    #[test]
    fn dacl_users_read_execute_is_ok() {
        let a = [ace(OwnerKind::System, FULL), ace(OwnerKind::Administrators, FULL), ace(OwnerKind::Other, RX)];
        assert!(dacl_is_admin_only(Some(&a)));
    }

    #[test]
    fn dacl_admins_and_system_only_is_ok() {
        let a = [ace(OwnerKind::System, FULL), ace(OwnerKind::Administrators, FULL)];
        assert!(dacl_is_admin_only(Some(&a)));
    }

    #[test]
    fn dacl_authenticated_users_modify_is_refused() {
        let a = [ace(OwnerKind::Administrators, FULL), ace(OwnerKind::Other, MODIFY)];
        assert!(!dacl_is_admin_only(Some(&a)));
    }

    #[test]
    fn dacl_generic_write_is_refused() {
        assert!(!dacl_is_admin_only(Some(&[ace(OwnerKind::Other, 0x4000_0000)])));
        assert!(!dacl_is_admin_only(Some(&[ace(OwnerKind::Other, 0x1000_0000)])));
    }

    #[test]
    fn dacl_null_is_refused() {
        assert!(!dacl_is_admin_only(None));
    }

    #[test]
    fn dacl_ignores_deny_and_inherit_only_entries() {
        let deny = Ace { sid: OwnerKind::Other, mask: FULL, inherit_only: false, deny: true };
        let creator_owner = Ace { sid: OwnerKind::Other, mask: FULL, inherit_only: true, deny: false };
        assert!(dacl_is_admin_only(Some(&[ace(OwnerKind::Administrators, FULL), deny, creator_owner])));
    }

    #[test]
    fn plain_objects_owned_by_system_or_admins_are_ok() {
        for owner in [OwnerKind::System, OwnerKind::Administrators] {
            assert_eq!(check_object(Path::new(P), &facts(owner, false, true, 1)), Ok(()));
            assert_eq!(check_object(Path::new(P), &facts(owner, false, false, 1)), Ok(()));
        }
    }
}
