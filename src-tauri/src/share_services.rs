//! "Send to Squad member" in every app's Services menu (ADR-0323).
//!
//! `Info.plist` declares the service (`NSServices`, message `sendToSquad`);
//! this module is its provider. It reads what was selected (files, links,
//! text) from the service pasteboard and hands it to Squad's own share
//! extension through `NSSharingService`, so the Services item and the Share
//! menu are one sheet with one send path. Nothing is sent from here.

/// The `NSMessage` in Info.plist; the provider's selector is `<message>:userData:error:`.
pub(crate) const SERVICE_MESSAGE: &str = "sendToSquad";
/// The share extension's `CFBundleDisplayName`, which is the service title
/// macOS gives it (scripts/build-share-extension.mjs).
pub(crate) const SHARE_SERVICE_TITLE: &str = "Squad";

#[cfg(target_os = "macos")]
mod macos {
    use super::SHARE_SERVICE_TITLE;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, NSObject};
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSAlert, NSApplication};
    use objc2_foundation::NSString;
    use std::cell::RefCell;

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "SquadServicesProvider"]
        struct ServicesProvider;

        impl ServicesProvider {
            #[unsafe(method(sendToSquad:userData:error:))]
            fn send_to_squad(&self, pasteboard: &AnyObject, _data: Option<&AnyObject>, _error: *mut *mut AnyObject) {
                if let Some(marker) = MainThreadMarker::new() {
                    share(pasteboard, marker);
                }
            }
        }
    );

    thread_local! {
        /// NSApp holds its services provider weakly; so does nothing hold a
        /// sharing service while its sheet is up. Both are kept here.
        static PROVIDER: RefCell<Option<Retained<ServicesProvider>>> = const { RefCell::new(None) };
        static SERVICE: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    }

    #[link(name = "AppKit", kind = "framework")]
    extern "C" {
        fn NSUpdateDynamicServices();
    }

    pub(crate) fn install() {
        let Some(marker) = MainThreadMarker::new() else { return };
        let provider: Retained<ServicesProvider> = unsafe { msg_send![ServicesProvider::alloc(marker), init] };
        let app = NSApplication::sharedApplication(marker);
        unsafe {
            let _: () = msg_send![&*app, setServicesProvider: &*provider];
            NSUpdateDynamicServices();
        }
        PROVIDER.with(|slot| *slot.borrow_mut() = Some(provider));
    }

    fn class(name: &str) -> Option<&'static AnyClass> {
        AnyClass::get(&std::ffi::CString::new(name).ok()?)
    }

    /// Files, links and text on the service pasteboard, as NSURL / NSString
    /// objects the share extension reads like the Share menu's items.
    fn items(pasteboard: &AnyObject) -> Option<Retained<AnyObject>> {
        let (url, string, array) = (class("NSURL")?, class("NSString")?, class("NSArray")?);
        unsafe {
            let classes: Retained<AnyObject> = msg_send![array, arrayWithObjects: [url as *const AnyClass, string as *const AnyClass].as_ptr(), count: 2usize];
            let read: Option<Retained<AnyObject>> = msg_send![pasteboard, readObjectsForClasses: &*classes, options: std::ptr::null::<AnyObject>()];
            read.filter(|found| {
                let count: usize = msg_send![&**found, count];
                count > 0
            })
        }
    }

    fn share(pasteboard: &AnyObject, marker: MainThreadMarker) {
        let Some(items) = items(pasteboard) else { return };
        let Some(sharing) = class("NSSharingService") else { return };
        let service = unsafe {
            let services: Retained<AnyObject> = msg_send![sharing, sharingServicesForItems: &*items];
            let count: usize = msg_send![&*services, count];
            (0..count).find_map(|index| {
                let service: Retained<AnyObject> = msg_send![&*services, objectAtIndex: index];
                let title: Retained<NSString> = msg_send![&*service, title];
                (title.to_string() == SHARE_SERVICE_TITLE).then_some(service)
            })
        };
        let app = NSApplication::sharedApplication(marker);
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
        match service {
            Some(service) => {
                unsafe {
                    let _: () = msg_send![&*service, performWithItems: &*items];
                }
                SERVICE.with(|slot| *slot.borrow_mut() = Some(service));
            }
            None => {
                let alert = NSAlert::new(marker);
                alert.setMessageText(&NSString::from_str("Squad's share extension is turned off"));
                alert.setInformativeText(&NSString::from_str(
                    "Turn on Squad in System Settings › General › Login Items & Extensions › Sharing, then try again.",
                ));
                alert.runModal();
            }
        }
    }
}

/// Registers Squad as the provider of "Send to Squad member". Main thread.
pub(crate) fn install() {
    #[cfg(target_os = "macos")]
    macos::install();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn info_plist_declares_the_service_this_module_provides() {
        let plist = include_str!("../Info.plist");
        assert!(plist.contains("<key>NSServices</key>"));
        assert!(plist.contains(&format!("<string>{SERVICE_MESSAGE}</string>")));
        assert!(plist.contains("<string>Send to Squad member</string>"));
        assert!(plist.contains("<string>Autohand Squad</string>"), "NSPortName is the app's name");
        for kind in ["public.utf8-plain-text", "public.url", "public.file-url"] {
            assert!(plist.contains(&format!("<string>{kind}</string>")), "{kind} is offered");
        }
    }

    #[test]
    fn the_share_extension_title_is_the_one_the_build_gives_it() {
        let build = include_str!("../../scripts/build-share-extension.mjs");
        assert!(build.contains(&format!("displayName: '{SHARE_SERVICE_TITLE}'")));
    }
}
