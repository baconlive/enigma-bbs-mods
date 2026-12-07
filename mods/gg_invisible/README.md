# Invisible login for ENiGMA½

Mystic asks the sysop, at login, whether the call should be invisible.
ENiGMA½ has the flag (`NotVisible`, toggled from the user status menu or by
the WFC), but nothing asks for it at login, and by the time a caller can
toggle it the login is already in the last callers list. This mod is that
question.

It is a step of the login sequence. To the root user and the groups you
configure it asks:

```
Invisible login? (y/N)
```

Everyone else goes through without seeing anything. With a **yes**, for
this call only:

- the caller is hidden from who's online (the flag lasts until logoff, as
  ENiGMA's own toggle);
- the entry this login wrote in the login history is removed, so the last
  callers list does not show it, and the live "last caller" (`LC` MCI
  codes) goes back to the call before;
- other mods are told (see below), so they can keep the call to
  themselves.

## Menu

Put it between the welcome art and what follows it, so it comes before the
last callers and who's online screens:

```hjson
fullLoginSequenceLoginArt: {
    art: WELCOME
    config: { pause: true }
    next: loginInvisible
}

loginInvisible: {
    desc: Logging In
    module: @userModule:gg_invisible
    next: fullLoginSequenceFastLogonConfirm
    config: {
        invisible: {
            groups: [ "sysops" ]   //  besides the root user; [] for root only
            default: no            //  what ENTER means: yes or no
            prompt: "|08Invisible login? |07(|15y|07/|15N|07) "
            yes: "|15Yes|07, invisible."
            no: "|15No"
        }
    }
}
```

`Y` and `N` answer; `ENTER` takes `default` (`no` unless set). With
`default: yes`, write the prompt as `(Y/n)`.

## For other mods

ENiGMA fires `UserLogin` as soon as the password checks out, before any
menu, so a mod that announces logins (to a network, a chat, a web page)
would announce an invisible one anyway. Listen to this mod's event instead.
It comes once per login, for every caller (asked or not), when the answer
is known:

```js
const Events = require('../../core/events.js');

Events.on('cloud.gglab.enigma-bbs-invisible.decided', ({ user, client, visible }) => {
    if (visible) {
        //  announce the call
    }
});
```

The name is also exported as `VisibilityEvent` by `gg_invisible.js`.
[gg_ilc](../gg_ilc) does this with `waitForVisibility: true`.

## Requirements

ENiGMA½ 0.7.x.
