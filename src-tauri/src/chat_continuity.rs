//! Handoff between Mac and iPhone (ADR-0327).
//!
//! The chat open in Squad's main window is advertised to the person's other
//! Apple devices as an `NSUserActivity` of type [`ACTIVITY_TYPE`]
//! (`NSUserActivityTypes` in Info.plist); one arriving from Squad for iPhone
//! becomes the app route `/continue?…`, which the web app resolves to the
//! chat and message (src/lib/chat-continuity.js). The payload is ids and the
//! computer's name, never a prompt or a reply:
//!
//!   v = 1, computer, kind = "member" | "group", chat, message?, computerName?
//!
//! Squad for iPhone builds and reads the same keys
//! (SquadMobileCore/Handoff.swift); the web app, this file and the phone
//! check the same cases.
//!
//! The Dock's Handoff icon reaches the app through the application delegate's
//! `application:continueUserActivity:restorationHandler:`. The delegate is
//! tao's, and tao 0.35 answers that message only for web-browsing activities
//! (universal links) and says no to every other type, so this module puts its
//! own two methods on the delegate's class and passes anything that is not a
//! Squad chat on to tao's.

use std::sync::Arc;
use tauri::{AppHandle, Url, WebviewWindow};

use crate::{lock, Shell, MAIN_WINDOW};

/// Listed under `NSUserActivityTypes` here and in Squad for iPhone. Handoff
/// matches this string and the Team ID; the bundle ids differ.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const ACTIVITY_TYPE: &str = "ai.autohand.squad.chat";
const VERSION: i64 = 1;
const NAME_LIMIT: usize = 100;

/// A chat as it travels between devices.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ChatActivity {
    pub(crate) computer: String,
    pub(crate) kind: ChatKind,
    pub(crate) chat: String,
    pub(crate) message: Option<String>,
    pub(crate) computer_name: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChatKind {
    Member,
    Group,
}

impl ChatKind {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "member" => Some(Self::Member),
            "group" => Some(Self::Group),
            _ => None,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::Group => "group",
        }
    }
}

/// 1 to 200 printable ASCII characters, no space: what Squad's ids are made of.
pub(crate) fn is_id(value: &str) -> bool {
    (1..=200).contains(&value.len()) && value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn clean_name(value: &str) -> Option<String> {
    let name: String = value.chars().filter(|c| !c.is_control()).collect();
    let name = name.trim();
    (!name.is_empty() && name.chars().count() <= NAME_LIMIT).then(|| name.to_owned())
}

impl ChatActivity {
    /// Anything that is not exactly a version 1 chat is refused whole; an
    /// unusable message id or name is dropped and the chat still opens.
    pub(crate) fn new(
        version: i64,
        computer: &str,
        kind: &str,
        chat: &str,
        message: Option<&str>,
        computer_name: Option<&str>,
    ) -> Option<Self> {
        if version != VERSION || !is_id(computer) || !is_id(chat) {
            return None;
        }
        Some(Self {
            computer: computer.to_owned(),
            kind: ChatKind::parse(kind)?,
            chat: chat.to_owned(),
            message: message.filter(|id| is_id(id)).map(str::to_owned),
            computer_name: computer_name.and_then(clean_name),
        })
    }

    /// `/continue?v=1&computer=…&kind=…&chat=…[&turn=…][&computerName=…]`,
    /// read by `continuityFromRoute` in the web app. The message travels as
    /// `turn`: the app reads `message` on any route as "scroll to this row".
    pub(crate) fn route(&self) -> String {
        let mut route = format!(
            "/continue?v={VERSION}&computer={}&kind={}&chat={}",
            encode(&self.computer),
            self.kind.as_str(),
            encode(&self.chat)
        );
        if let Some(message) = &self.message {
            route.push_str("&turn=");
            route.push_str(&encode(message));
        }
        if let Some(name) = &self.computer_name {
            route.push_str("&computerName=");
            route.push_str(&encode(name));
        }
        route
    }
}

/// Percent-encodes everything but RFC 3986 unreserved characters.
fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// What the web app sends: the payload it built, plus a title for the
/// activity ("Chat with Abner").
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivityRequest {
    v: i64,
    computer: String,
    kind: String,
    chat: String,
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    computer_name: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

impl ActivityRequest {
    fn validated(&self) -> Result<(ChatActivity, String), String> {
        let activity = ChatActivity::new(
            self.v,
            &self.computer,
            &self.kind,
            &self.chat,
            self.message.as_deref(),
            self.computer_name.as_deref(),
        )
        .ok_or("That chat cannot be handed to another device.")?;
        let title = self
            .title
            .as_deref()
            .and_then(clean_name)
            .unwrap_or_else(|| "Squad chat".to_owned());
        Ok((activity, title))
    }
}

fn validate_caller(label: &str, caller: &Url, bridge: &Url) -> Result<(), String> {
    if label != MAIN_WINDOW {
        return Err("Handoff follows Squad's main window.".into());
    }
    if caller.origin() != bridge.origin()
        || !caller.username().is_empty()
        || caller.password().is_some()
    {
        return Err("The Handoff request is not from the local Squad app.".into());
    }
    Ok(())
}

/// The chat on screen in the main window, or `None` when it shows no chat.
#[tauri::command]
pub(crate) async fn squad_set_chat_continuity(
    app: AppHandle,
    window: WebviewWindow,
    shell: tauri::State<'_, Arc<Shell>>,
    activity: Option<ActivityRequest>,
    context_generation: String,
) -> Result<serde_json::Value, String> {
    let owned = crate::require_native_context(&context_generation, false)?;
    let bridge = lock(&shell.app_url)
        .as_deref()
        .and_then(|value| Url::parse(value).ok())
        .ok_or("Squad is still starting.")?;
    let caller = window.url().map_err(|error| error.to_string())?;
    validate_caller(window.label(), &caller, &bridge)?;
    let request = activity
        .as_ref()
        .map(ActivityRequest::validated)
        .transpose()?;
    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let result = crate::require_current_native_context(&owned).map(|_| {
                macos::advertise(request.as_ref().map(|(chat, title)| (chat, title.as_str())));
                serde_json::json!({"supported": true, "advertising": request.is_some()})
            });
            let _ = sender.send(result);
        })
        .map_err(|error| error.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver
                .recv()
                .map_err(|_| "The Handoff update was cancelled.".to_owned())?
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, owned, request);
        Ok(serde_json::json!({"supported": false}))
    }
}

/// Receives chats handed over from another device. Main thread, once the
/// application delegate exists.
pub(crate) fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        macos::install(Box::new(move |chat| {
            crate::open_app_route(&handle, chat.route())
        }));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Stops advertising: the Squad on screen changed (sign-out, another account).
pub(crate) fn clear(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(|| macos::advertise(None));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
mod macos {
    use super::{ChatActivity, ACTIVITY_TYPE, VERSION};
    use objc2::ffi;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
    use objc2::{class, msg_send, sel, MainThreadMarker};
    use objc2_app_kit::NSApplication;
    use objc2_foundation::NSString;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::ffi::{c_char, c_void};
    use std::sync::Mutex;

    type Handler = Box<dyn Fn(ChatActivity)>;
    type ContinueImp =
        unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, &AnyObject, *mut c_void) -> Bool;
    type WillContinueImp =
        unsafe extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject, &AnyObject) -> Bool;

    thread_local! {
        /// The activity being advertised. Nothing else holds it.
        static CURRENT: RefCell<Option<(ChatActivity, Retained<AnyObject>)>> = const { RefCell::new(None) };
        static HANDLER: RefCell<Option<Handler>> = const { RefCell::new(None) };
    }

    /// What each delegate class answered before this module's methods went
    /// on it, by class address: (continue, willContinue).
    static ORIGINALS: Mutex<Option<HashMap<usize, (Option<Imp>, Option<Imp>)>>> = Mutex::new(None);

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFGetTypeID(object: *const c_void) -> usize;
        fn CFBooleanGetTypeID() -> usize;
    }

    fn string(value: &str) -> Retained<NSString> {
        NSString::from_str(value)
    }

    /// The `userInfo` both apps read: strings, and `v` as a number.
    pub(super) fn user_info(chat: &ChatActivity) -> Retained<AnyObject> {
        unsafe {
            let info: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
            let version: Retained<AnyObject> = msg_send![class!(NSNumber), numberWithLongLong: VERSION];
            let _: () = msg_send![&*info, setObject: &*version, forKey: &*string("v")];
            let mut entries = vec![
                ("computer", chat.computer.as_str()),
                ("kind", chat.kind.as_str()),
                ("chat", chat.chat.as_str()),
            ];
            if let Some(message) = &chat.message {
                entries.push(("message", message));
            }
            if let Some(name) = &chat.computer_name {
                entries.push(("computerName", name));
            }
            for (key, value) in entries {
                let _: () = msg_send![&*info, setObject: &*string(value), forKey: &*string(key)];
            }
            info
        }
    }

    pub(super) fn make_activity(chat: &ChatActivity, title: &str) -> Retained<AnyObject> {
        unsafe {
            let activity: Retained<AnyObject> = msg_send![
                msg_send![class!(NSUserActivity), alloc],
                initWithActivityType: &*string(ACTIVITY_TYPE)
            ];
            apply(&activity, chat, title);
            let _: () = msg_send![&*activity, setEligibleForHandoff: true];
            // The person's own devices only: not Spotlight, not a public index.
            let _: () = msg_send![&*activity, setEligibleForSearch: false];
            let _: () = msg_send![&*activity, setEligibleForPublicIndexing: false];
            activity
        }
    }

    fn apply(activity: &AnyObject, chat: &ChatActivity, title: &str) {
        unsafe {
            let _: () = msg_send![activity, setTitle: &*string(title)];
            let _: () = msg_send![activity, setUserInfo: &*user_info(chat)];
            let keys = [string("v"), string("computer"), string("kind"), string("chat")];
            let pointers: Vec<*const NSString> = keys.iter().map(|key| &**key as *const NSString).collect();
            let required: Retained<AnyObject> =
                msg_send![class!(NSSet), setWithObjects: pointers.as_ptr(), count: pointers.len()];
            let _: () = msg_send![activity, setRequiredUserInfoKeys: &*required];
        }
    }

    /// Makes `chat` the app's current activity, or stops advertising.
    /// The same chat at another message updates the activity in place.
    pub(super) fn advertise(next: Option<(&ChatActivity, &str)>) {
        CURRENT.with(|slot| {
            let mut slot = slot.borrow_mut();
            match next {
                None => {
                    if let Some((_, activity)) = slot.take() {
                        unsafe {
                            let _: () = msg_send![&*activity, invalidate];
                        }
                    }
                }
                Some((chat, title)) => {
                    let same_chat = slot.as_ref().is_some_and(|(current, _)| {
                        current.computer == chat.computer && current.kind == chat.kind && current.chat == chat.chat
                    });
                    if same_chat {
                        let (current, activity) = slot.as_mut().expect("checked above");
                        apply(activity, chat, title);
                        *current = chat.clone();
                    } else {
                        if let Some((_, old)) = slot.take() {
                            unsafe {
                                let _: () = msg_send![&*old, invalidate];
                            }
                        }
                        *slot = Some((chat.clone(), make_activity(chat, title)));
                    }
                    if let Some((_, activity)) = slot.as_ref() {
                        unsafe {
                            let _: () = msg_send![&**activity, becomeCurrent];
                        }
                    }
                }
            }
        });
    }

    fn text(object: Option<Retained<AnyObject>>) -> Option<String> {
        let object = object?;
        unsafe {
            let is_string: bool = msg_send![&*object, isKindOfClass: class!(NSString)];
            if !is_string {
                return None;
            }
            let string: Retained<NSString> = Retained::cast_unchecked(object);
            Some(string.to_string())
        }
    }

    /// `v` as a whole number; a boolean is not a version.
    fn whole_number(object: Option<Retained<AnyObject>>) -> Option<i64> {
        let object = object?;
        unsafe {
            let is_number: bool = msg_send![&*object, isKindOfClass: class!(NSNumber)];
            if !is_number || CFGetTypeID(Retained::as_ptr(&object).cast()) == CFBooleanGetTypeID() {
                return None;
            }
            let whole: i64 = msg_send![&*object, longLongValue];
            let exact: f64 = msg_send![&*object, doubleValue];
            (exact == whole as f64).then_some(whole)
        }
    }

    fn is_ours(activity_type: &AnyObject) -> bool {
        unsafe { msg_send![activity_type, isEqualToString: &*string(ACTIVITY_TYPE)] }
    }

    /// The chat in an `NSUserActivity`, if it is a Squad chat this app can read.
    pub(super) fn read(activity: &AnyObject) -> Option<ChatActivity> {
        unsafe {
            let kind: Retained<AnyObject> = msg_send![activity, activityType];
            if !is_ours(&kind) {
                return None;
            }
            let info: Option<Retained<AnyObject>> = msg_send![activity, userInfo];
            let info = info?;
            let get = |key: &str| -> Option<Retained<AnyObject>> { msg_send![&*info, objectForKey: &*string(key)] };
            ChatActivity::new(
                whole_number(get("v"))?,
                &text(get("computer"))?,
                &text(get("kind"))?,
                &text(get("chat"))?,
                text(get("message")).as_deref(),
                text(get("computerName")).as_deref(),
            )
        }
    }

    fn originals(this: &AnyObject) -> (Option<Imp>, Option<Imp>) {
        let class = unsafe { ffi::object_getClass(this) } as usize;
        ORIGINALS
            .lock()
            .ok()
            .and_then(|map| map.as_ref().and_then(|map| map.get(&class).copied()))
            .unwrap_or((None, None))
    }

    unsafe extern "C-unwind" fn continue_activity(
        this: &AnyObject,
        selector: Sel,
        application: *mut AnyObject,
        activity: &AnyObject,
        restoration: *mut c_void,
    ) -> Bool {
        let kind: Retained<AnyObject> = msg_send![activity, activityType];
        if is_ours(&kind) {
            // Ours either way: one this version cannot read is dropped here,
            // not offered to anything else.
            if let Some(chat) = read(activity) {
                HANDLER.with(|handler| {
                    if let Some(handler) = handler.borrow().as_ref() {
                        handler(chat);
                    }
                });
            }
            return Bool::YES;
        }
        match originals(this).0 {
            Some(original) => {
                let original: ContinueImp = std::mem::transmute(original);
                original(this, selector, application, activity, restoration)
            }
            None => Bool::NO,
        }
    }

    unsafe extern "C-unwind" fn will_continue(
        this: &AnyObject,
        selector: Sel,
        application: *mut AnyObject,
        activity_type: &AnyObject,
    ) -> Bool {
        if is_ours(activity_type) {
            return Bool::YES;
        }
        match originals(this).1 {
            Some(original) => {
                let original: WillContinueImp = std::mem::transmute(original);
                original(this, selector, application, activity_type)
            }
            None => Bool::NO,
        }
    }

    /// Puts this module's two methods on `delegate`'s class, keeping what the
    /// class answered before. Once per class.
    pub(super) fn install_on(delegate: &AnyObject) {
        let class = unsafe { ffi::object_getClass(delegate) };
        let mut guard = match ORIGINALS.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        let map = guard.get_or_insert_with(HashMap::new);
        if map.contains_key(&(class as usize)) {
            return;
        }
        let bool_code = if cfg!(target_arch = "aarch64") { "B" } else { "c" };
        let replace = |selector: Sel, imp: Imp, fallback: String| -> Option<Imp> {
            unsafe {
                let method = ffi::class_getInstanceMethod(class, selector);
                let original = if method.is_null() { None } else { ffi::method_getImplementation(method) };
                let fallback = std::ffi::CString::new(fallback).expect("no NUL in an encoding");
                let types: *const c_char = if method.is_null() { fallback.as_ptr() } else { ffi::method_getTypeEncoding(method) };
                // Adds the method to this class when only a superclass had
                // it, replaces it when the class itself did.
                ffi::class_replaceMethod(class as *mut AnyClass, selector, imp, types);
                original
            }
        };
        let continue_original = replace(
            sel!(application:continueUserActivity:restorationHandler:),
            unsafe { std::mem::transmute::<ContinueImp, Imp>(continue_activity) },
            format!("{bool_code}@:@@@?"),
        );
        let will_original = replace(
            sel!(application:willContinueUserActivityWithType:),
            unsafe { std::mem::transmute::<WillContinueImp, Imp>(will_continue) },
            format!("{bool_code}@:@@"),
        );
        map.insert(class as usize, (continue_original, will_original));
    }

    pub(super) fn set_handler(handler: Handler) {
        HANDLER.with(|slot| *slot.borrow_mut() = Some(handler));
    }

    pub(super) fn install(handler: Handler) {
        let Some(marker) = MainThreadMarker::new() else { return };
        let app = NSApplication::sharedApplication(marker);
        let delegate: Option<Retained<AnyObject>> = unsafe { msg_send![&*app, delegate] };
        let Some(delegate) = delegate else {
            eprintln!("Handoff: the application has no delegate to receive chats.");
            return;
        };
        set_handler(handler);
        install_on(&delegate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMPUTER: &str = "5b0e7a52-6c0e-4c61-9d3b-0a4f3c1d2e9f";

    fn chat() -> ChatActivity {
        ChatActivity::new(1, COMPUTER, "member", "abner", Some("chat-1764812345678-ab12"), Some("Studio Mac")).unwrap()
    }

    #[test]
    fn info_plist_declares_the_activity_type() {
        let plist = include_str!("../Info.plist");
        let types = plist.split("<key>NSUserActivityTypes</key>").nth(1).expect("NSUserActivityTypes is declared");
        let types = types.split("</array>").next().unwrap();
        assert!(types.contains(&format!("<string>{ACTIVITY_TYPE}</string>")), "Handoff ignores a type the app does not list");
    }

    #[test]
    fn the_web_app_names_the_same_type_and_route() {
        let web = include_str!("../../src/lib/chat-continuity.js");
        assert!(web.contains(&format!("CHAT_ACTIVITY_TYPE = \"{ACTIVITY_TYPE}\"")));
        assert!(web.contains("CONTINUE_ROUTE = \"/continue\""));
        assert!(web.contains("\"squad_set_chat_continuity\""));
    }

    #[test]
    fn shared_refusals() {
        assert!(ChatActivity::new(1, COMPUTER, "member", "abner", None, None).is_some());
        assert!(ChatActivity::new(2, COMPUTER, "member", "abner", None, None).is_none(), "a later version is not guessed at");
        assert!(ChatActivity::new(0, COMPUTER, "member", "abner", None, None).is_none());
        assert!(ChatActivity::new(1, COMPUTER, "channel", "abner", None, None).is_none());
        assert!(ChatActivity::new(1, "", "member", "abner", None, None).is_none());
        assert!(ChatActivity::new(1, COMPUTER, "member", "two words", None, None).is_none());
        assert!(ChatActivity::new(1, COMPUTER, "member", "line\nbreak", None, None).is_none());
        assert!(ChatActivity::new(1, COMPUTER, "member", "café", None, None).is_none(), "ids are ASCII");
        assert!(ChatActivity::new(1, COMPUTER, "member", &"a".repeat(201), None, None).is_none());
        assert!(ChatActivity::new(1, COMPUTER, "member", &"a".repeat(200), None, None).is_some());
        assert!(is_id("chat-1764812345678-ab12:#@._"));
    }

    #[test]
    fn shared_leniency() {
        let odd = ChatActivity::new(1, COMPUTER, "member", "abner", Some("has space"), Some("  Studio\u{0007} Mac \n")).unwrap();
        assert_eq!(odd.message, None, "an unusable message id opens the chat at its latest message");
        assert_eq!(odd.computer_name.as_deref(), Some("Studio Mac"));
        let long = ChatActivity::new(1, COMPUTER, "group", "g1", None, Some(&"n".repeat(101))).unwrap();
        assert_eq!(long.computer_name, None);
        assert_eq!(long.kind, ChatKind::Group);
    }

    #[test]
    fn the_route_carries_the_payload_and_nothing_else() {
        assert_eq!(
            chat().route(),
            format!("/continue?v=1&computer={COMPUTER}&kind=member&chat=abner&turn=chat-1764812345678-ab12&computerName=Studio%20Mac")
        );
        let group = ChatActivity::new(1, COMPUTER, "group", "group-launch-crew", None, None).unwrap();
        assert_eq!(group.route(), format!("/continue?v=1&computer={COMPUTER}&kind=group&chat=group-launch-crew"));
        let odd = ChatActivity::new(1, COMPUTER, "member", "a&b=c#d?e/f", Some("m%1"), Some("Igor’s Mac & co")).unwrap();
        assert_eq!(
            odd.route(),
            format!("/continue?v=1&computer={COMPUTER}&kind=member&chat=a%26b%3Dc%23d%3Fe%2Ff&turn=m%251&computerName=Igor%E2%80%99s%20Mac%20%26%20co")
        );
    }

    #[test]
    fn only_the_main_window_on_the_bridge_origin_may_advertise() {
        let bridge = Url::parse("http://127.0.0.1:19821").unwrap();
        let ok = Url::parse("http://127.0.0.1:19821/conversations/new?member=abner").unwrap();
        assert!(validate_caller(MAIN_WINDOW, &ok, &bridge).is_ok());
        assert!(validate_caller("quick-chat", &ok, &bridge).is_err());
        assert!(validate_caller(MAIN_WINDOW, &Url::parse("http://127.0.0.1:19822/").unwrap(), &bridge).is_err());
        assert!(validate_caller(MAIN_WINDOW, &Url::parse("http://user@127.0.0.1:19821/").unwrap(), &bridge).is_err());
        assert!(validate_caller(MAIN_WINDOW, &Url::parse("https://example.com/").unwrap(), &bridge).is_err());
    }

    #[test]
    fn a_request_from_the_web_app_is_validated_again() {
        let request: ActivityRequest = serde_json::from_value(serde_json::json!({
            "v": 1, "computer": COMPUTER, "kind": "member", "chat": "abner",
            "message": "chat-1764812345678-ab12", "computerName": "Studio Mac", "title": "Chat with Abner"
        }))
        .unwrap();
        let (activity, title) = request.validated().unwrap();
        assert_eq!(activity, chat());
        assert_eq!(title, "Chat with Abner");
        let bad: ActivityRequest = serde_json::from_value(serde_json::json!({"v": 1, "computer": COMPUTER, "kind": "channel", "chat": "general"})).unwrap();
        assert!(bad.validated().is_err());
        let untitled: ActivityRequest = serde_json::from_value(serde_json::json!({"v": 1, "computer": COMPUTER, "kind": "group", "chat": "g1"})).unwrap();
        assert_eq!(untitled.validated().unwrap().1, "Squad chat");
    }

    #[cfg(target_os = "macos")]
    mod native {
        use super::super::macos::{install_on, make_activity, read, set_handler};
        use super::super::{ChatActivity, ACTIVITY_TYPE};
        use super::{chat, COMPUTER};
        use objc2::rc::Retained;
        use objc2::runtime::{AnyObject, Bool, NSObject};
        use objc2::{class, define_class, msg_send, ClassType};
        use objc2_foundation::NSString;
        use std::cell::RefCell;
        use std::rc::Rc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        static TAO_CONTINUE_CALLS: AtomicUsize = AtomicUsize::new(0);
        static TAO_WILL_CALLS: AtomicUsize = AtomicUsize::new(0);

        define_class!(
            /// Answers the two messages the way tao 0.35's delegate does:
            /// yes for a web-browsing activity, no for everything else.
            #[unsafe(super(NSObject))]
            #[name = "SquadTestTaoLikeDelegate"]
            struct TaoLikeDelegate;

            impl TaoLikeDelegate {
                #[unsafe(method(application:continueUserActivity:restorationHandler:))]
                fn continue_activity(&self, _app: *mut AnyObject, activity: &AnyObject, _restore: *mut std::ffi::c_void) -> Bool {
                    TAO_CONTINUE_CALLS.fetch_add(1, Ordering::SeqCst);
                    let kind: Retained<NSString> = unsafe { msg_send![activity, activityType] };
                    Bool::new(kind.to_string() == "NSUserActivityTypeBrowsingWeb")
                }
                #[unsafe(method(application:willContinueUserActivityWithType:))]
                fn will_continue(&self, _app: *mut AnyObject, kind: &NSString) -> Bool {
                    TAO_WILL_CALLS.fetch_add(1, Ordering::SeqCst);
                    Bool::new(kind.to_string() == "NSUserActivityTypeBrowsingWeb")
                }
            }
        );

        define_class!(
            /// A delegate that answers neither message.
            #[unsafe(super(NSObject))]
            #[name = "SquadTestBareDelegate"]
            struct BareDelegate;
            impl BareDelegate {}
        );

        fn activity_of(kind: &str) -> Retained<AnyObject> {
            unsafe { msg_send![msg_send![class!(NSUserActivity), alloc], initWithActivityType: &*NSString::from_str(kind)] }
        }

        fn deliver(delegate: &AnyObject, activity: &AnyObject) -> bool {
            let answer: Bool = unsafe {
                msg_send![delegate, application: std::ptr::null_mut::<AnyObject>(), continueUserActivity: activity, restorationHandler: std::ptr::null_mut::<std::ffi::c_void>()]
            };
            answer.as_bool()
        }

        fn will(delegate: &AnyObject, kind: &str) -> bool {
            let answer: Bool = unsafe {
                msg_send![delegate, application: std::ptr::null_mut::<AnyObject>(), willContinueUserActivityWithType: &*NSString::from_str(kind)]
            };
            answer.as_bool()
        }

        fn received() -> Rc<RefCell<Vec<ChatActivity>>> {
            let seen = Rc::new(RefCell::new(Vec::new()));
            let sink = seen.clone();
            set_handler(Box::new(move |chat| sink.borrow_mut().push(chat)));
            seen
        }

        #[test]
        fn an_activity_round_trips_through_nsuseractivity() {
            let activity = make_activity(&chat(), "Chat with Abner");
            assert_eq!(read(&activity), Some(chat()));
            unsafe {
                let kind: Retained<NSString> = msg_send![&*activity, activityType];
                assert_eq!(kind.to_string(), ACTIVITY_TYPE);
                let handoff: bool = msg_send![&*activity, isEligibleForHandoff];
                let search: bool = msg_send![&*activity, isEligibleForSearch];
                let public: bool = msg_send![&*activity, isEligibleForPublicIndexing];
                assert!(handoff && !search && !public, "the person's own devices only");
                let info: Retained<AnyObject> = msg_send![&*activity, userInfo];
                let count: usize = msg_send![&*info, count];
                assert_eq!(count, 6, "v, computer, kind, chat, message, computerName");
                let required: Retained<AnyObject> = msg_send![&*activity, requiredUserInfoKeys];
                let required_count: usize = msg_send![&*required, count];
                assert_eq!(required_count, 4);
                let _: () = msg_send![&*activity, invalidate];
            }
        }

        #[test]
        fn what_another_device_sends_is_read_strictly() {
            let set = |pairs: &[(&str, Retained<AnyObject>)]| -> Retained<AnyObject> {
                let activity = activity_of(ACTIVITY_TYPE);
                unsafe {
                    let info: Retained<AnyObject> = msg_send![class!(NSMutableDictionary), dictionary];
                    for (key, value) in pairs {
                        let _: () = msg_send![&*info, setObject: &**value, forKey: &*NSString::from_str(key)];
                    }
                    let _: () = msg_send![&*activity, setUserInfo: &*info];
                }
                activity
            };
            let text = |value: &str| -> Retained<AnyObject> { Retained::into_super(Retained::into_super(NSString::from_str(value))) };
            let number = |value: i64| -> Retained<AnyObject> { unsafe { msg_send![class!(NSNumber), numberWithLongLong: value] } };
            let yes: Retained<AnyObject> = unsafe { msg_send![class!(NSNumber), numberWithBool: true] };
            let half: Retained<AnyObject> = unsafe { msg_send![class!(NSNumber), numberWithDouble: 1.5f64] };
            let base = |v: Retained<AnyObject>| vec![("v", v), ("computer", text(COMPUTER)), ("kind", text("group")), ("chat", text("g1"))];

            let good = read(&set(&base(number(1)))).expect("a version 1 group chat");
            assert_eq!((good.chat.as_str(), good.message), ("g1", None));
            assert_eq!(read(&set(&base(number(2)))), None);
            assert_eq!(read(&set(&base(yes))), None, "a boolean is not a version");
            assert_eq!(read(&set(&base(half))), None);
            assert_eq!(read(&set(&base(text("1")))), None);
            assert_eq!(read(&set(&[("v", number(1)), ("computer", text(COMPUTER)), ("kind", text("group"))])), None, "no chat");
            assert_eq!(read(&set(&[("v", number(1)), ("computer", text(COMPUTER)), ("kind", text("group")), ("chat", number(7))])), None);
            assert_eq!(read(&activity_of(ACTIVITY_TYPE)), None, "no userInfo");
            let other = activity_of("com.example.other");
            assert_eq!(read(&other), None, "another app's type");
        }

        #[test]
        fn a_squad_chat_reaches_the_handler_and_everything_else_reaches_tao() {
            let delegate: Retained<TaoLikeDelegate> = unsafe { msg_send![TaoLikeDelegate::class(), new] };
            // Before: tao's delegate refuses the chat, which is why the Dock's
            // Handoff icon would open Squad and do nothing.
            let ours = make_activity(&chat(), "Chat with Abner");
            assert!(!deliver(&delegate, &ours));
            assert!(!will(&delegate, ACTIVITY_TYPE));
            let before = (TAO_CONTINUE_CALLS.load(Ordering::SeqCst), TAO_WILL_CALLS.load(Ordering::SeqCst));

            let seen = received();
            install_on(&delegate);
            install_on(&delegate); // twice is once
            assert!(will(&delegate, ACTIVITY_TYPE));
            assert!(deliver(&delegate, &ours));
            assert_eq!(*seen.borrow(), vec![chat()]);
            assert_eq!((TAO_CONTINUE_CALLS.load(Ordering::SeqCst), TAO_WILL_CALLS.load(Ordering::SeqCst)), before, "tao is not asked about a Squad chat");

            // A universal link still goes to tao, with tao's answer.
            let web = activity_of("NSUserActivityTypeBrowsingWeb");
            assert!(deliver(&delegate, &web));
            assert!(will(&delegate, "NSUserActivityTypeBrowsingWeb"));
            let other = activity_of("com.example.other");
            assert!(!deliver(&delegate, &other));
            assert_eq!(TAO_CONTINUE_CALLS.load(Ordering::SeqCst), before.0 + 2);
            assert_eq!(TAO_WILL_CALLS.load(Ordering::SeqCst), before.1 + 1);
            assert_eq!(seen.borrow().len(), 1);

            // A Squad activity this version cannot read is taken and dropped.
            let unreadable = activity_of(ACTIVITY_TYPE);
            assert!(deliver(&delegate, &unreadable));
            assert_eq!(seen.borrow().len(), 1);
            assert_eq!(TAO_CONTINUE_CALLS.load(Ordering::SeqCst), before.0 + 2);
        }

        #[test]
        fn a_delegate_without_the_methods_gains_them() {
            let delegate: Retained<BareDelegate> = unsafe { msg_send![BareDelegate::class(), new] };
            let responds: bool = unsafe { msg_send![&*delegate, respondsToSelector: objc2::sel!(application:continueUserActivity:restorationHandler:)] };
            assert!(!responds);
            let seen = received();
            install_on(&delegate);
            assert!(deliver(&delegate, &make_activity(&chat(), "Chat with Abner")));
            assert_eq!(seen.borrow().len(), 1);
            assert!(!deliver(&delegate, &activity_of("com.example.other")));
            assert!(!will(&delegate, "com.example.other"));
        }
    }
}
