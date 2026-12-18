## Summary
Settings → Preferences → Chrome profile says **"Detected: not set yet"** immediately after a completed apply run, while the same panel says "Last apply run used profile: default". Guide §7 says the Chrome-profile readout shows "the Chrome profile Jobly detected and the one your last run used."

Also note: the Applications tab's browser-profile dropdown offered "Default (fresh snapshot each run)" — the run in question used a fresh snapshot, yet the run window and blocker copy elsewhere reference "saved Chrome profile" behavior (guide §4: "Jobly can use your saved Chrome profile, so logins you already have carry over"). The two surfaces disagree about what profile is in play.

## Repro
1. Complete any apply run (or stop one).
2. Open Settings → Preferences → scroll to Chrome profile.

## Expected
"Detected:" should show the Chrome profile detected on this machine (or a clear reason why it can't), not "not set yet" after a run used one.

## Impact
Low-medium: users can't tell whether their logins will carry over — a key trust claim of the product.

## Evidence
qa-shots/17-prefs-bottom.png (Preferences bottom half captured in eval output; screenshot shows Memory/Updates/Chrome profile/Data sections)

🤖 Generated with [Claude Code](https://claude.com/claude-code)
