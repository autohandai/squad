//! Publish only the newest menu after AppKit stops tracking an open menu.
//! Called on the UI thread. Account revocation still clears the menu at once.

#[cfg(not(target_os = "macos"))]
pub fn when_idle(apply: impl FnOnce() + 'static) {
    apply();
}

#[cfg(target_os = "macos")]
pub fn when_idle(apply: impl FnOnce() + 'static) {
    use block2::RcBlock;
    use objc2_foundation::{NSArray, NSDefaultRunLoopMode, NSRunLoop};
    use std::cell::RefCell;

    thread_local! {
        static NEXT: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
    }

    if NEXT.with(|next| next.replace(Some(Box::new(apply))).is_some()) {
        return;
    }
    let publish = RcBlock::new(|| {
        if let Some(apply) = NEXT.with(RefCell::take) {
            apply();
        }
    });
    // SAFETY: The block captures nothing. It runs on this same run loop
    // and takes the pending closure out before calling it. The default
    // mode excludes NSEventTrackingRunLoopMode (including submenus).
    unsafe {
        NSRunLoop::currentRunLoop()
            .performInModes_block(&NSArray::from_slice(&[NSDefaultRunLoopMode]), &publish);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::when_idle;
    use objc2_app_kit::NSEventTrackingRunLoopMode;
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSRunLoop};
    use std::{cell::Cell, rc::Rc};

    #[test]
    fn tracking_defers_and_coalesces_menu_swaps() {
        let run_loop = NSRunLoop::currentRunLoop();
        let shown = Rc::new(Cell::new(0));
        for revision in 1..=3 {
            let next = shown.clone();
            when_idle(move || {
                assert_eq!(next.replace(revision), 0);
            });
            let until = NSDate::dateWithTimeIntervalSinceNow(0.01);
            run_loop.runMode_beforeDate(unsafe { NSEventTrackingRunLoopMode }, &until);
            assert_eq!(shown.get(), 0);
        }
        let until = NSDate::dateWithTimeIntervalSinceNow(0.05);
        run_loop.runMode_beforeDate(unsafe { NSDefaultRunLoopMode }, &until);
        assert_eq!(shown.get(), 3);
    }
}
