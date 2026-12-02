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
    fn plain_objects_owned_by_system_or_admins_are_ok() {
        for owner in [OwnerKind::System, OwnerKind::Administrators] {
            assert_eq!(check_object(Path::new(P), &facts(owner, false, true, 1)), Ok(()));
            assert_eq!(check_object(Path::new(P), &facts(owner, false, false, 1)), Ok(()));
        }
    }
}
