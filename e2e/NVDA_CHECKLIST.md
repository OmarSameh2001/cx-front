# NVDA screen-reader checklist

A manual pass for things axe can't judge: does the page make sense when it is only heard. About 45 minutes. Do it once in English and once in Arabic (switch the language in the app; NVDA needs an Arabic voice installed, otherwise check order and controls only).

## Setup
- NVDA with Firefox or Chrome, speech on, a keyboard only. No mouse for the whole pass.
- Start the app (`npm run build; npm start` in cx-front, API running). Sign in as `admin@acme.com` / `Password123!`.
- Make three items first: a questionnaire with one of each kind (text, long text, single choice, multiple choice, rating, scale, date, file) and one required question; an exam with a time limit and two sections; a kiosk (Organisation page, Kiosks, add, note the pairing code). Publish all of them and keep the public link.
- Useful keys: Tab / Shift+Tab (controls), Down arrow (read on), H (next heading), F (next form field), B (next button), NVDA+Space (switch browse/focus mode), NVDA+F7 (elements list).

Mark each line: pass, fail (what NVDA said), or n/a. A fail on a line marked **must** blocks release.

## 1. Public form (respondent, no sign-in)
Open the public link in a private window.
1. Page load. Expect: the form title read as a heading (level 1), then the intro. **must**
2. Press H. Expect: section titles are headings, in order.
3. Tab through the form. Each field reads its question as its name, its type ("edit", "combo box", "radio button 1 of 2", "check box") and "required" for the required one. **must**
4. Choice questions. Radio groups announce the group (the question) before the first option, and "selected" or "not selected". Arrow keys move inside the group.
5. Rating and scale. Each value is reachable by keyboard and announces its number or label, not "button" or "graphic".
6. Date. The field says the format it expects; a date typed by hand is accepted.
7. File upload. The control is called by its question, a chosen file's name is read, and an error (try a file that is too big) is announced by itself without moving focus. **must**
8. Press Submit with the required question empty. Expect: NVDA says the error text ("Please answer this question.") straight away, focus lands on the first invalid field, and that field reads "invalid entry". **must**
9. Progress bar (if the form has sections). Expect: "Progress, progress bar, 50%" style; the percentage updates politely when moving on, without interrupting.
10. Previous / Next. After Next, focus moves to the top of the new section (heading or first field), not back to the page top, and the new section's name is read.
11. Fill in and Submit. Expect: "Submitting..." on the button while it works, then the "Submitted" heading and the thank-you text announced without a Tab. **must**
12. "Save and finish later" (if on). Expect: "Saved. Keep the link below..." announced; the link field is named "Your link"; "Link copied" is announced after Copy link.
13. Visit a revoked or closed link. Expect: the "This form isn't available" heading is read on load.
14. Arabic: the page direction is right to left, reading order follows the screen, and Tab order goes right to left.

## 2. Exam page (signed in as an agent, `agent@acme.com`)
Assign the exam to the agent, open it from the dashboard.
1. Start screen. Attempt number, maximum attempts and time limit are read as plain text before the Start/answer area.
2. Timer. Expect: "Time left, timer", then the remaining time. It must not read every second. Check that it can be found with Tab or arrows, and that NVDA does not repeat it while you answer. **must**
3. Time warnings (set a 1-minute exam to try). Expect: a warning announced once or twice, not continuously; "Time is up. Submitting your answers..." announced at the end. **must**
4. Questions, errors and sections behave as in the public form (items 3 to 10 above). With sections and routes, Next must go to the section the answers lead to and say its name.
5. Save draft. Expect "Draft saved" announced; on a lost connection (turn Wi-Fi off) "Couldn't save the draft..." announced as an alert.
6. Leave attempt. Press Back or close the tab while in progress: the "You cannot leave the exam" message is read.
7. Submit with an unanswered question. Expect: a dialog announced as such ("Submit with unanswered questions?"), focus inside it, Tab stays inside it, Escape closes it and returns focus to the Submit button. **must**
8. After submitting, the result or "Submission saved" is announced, and focus is on the result heading.

## 3. Form builder (signed in as admin, open the questionnaire to edit)
1. Page. Form name is a heading; the sections and question cards are a list or regions you can jump through with H or D.
2. Add question. The button says "Add question"; after pressing it, focus moves to the new card's question box and NVDA says it is new.
3. Question card. Question text box, type select, "Required" check box and the delete button each have a name. Delete announces what will be deleted and asks first (confirmation announced). **must**
4. Reordering without a mouse. "Move question up" and "Move question down" buttons exist, work from the keyboard, and after the move NVDA says the new position or keeps focus on the moved card's button. **must**
5. Options of a choice question. Add, edit and remove options by keyboard; each option box is named "Option 1", "Option 2"...
6. Logic and scoring panels. Every select and number box has a label; a rule reads as a sentence ("Show this question if ...").
7. Save. Toasts (saved, failed) are announced without moving focus. **must**
8. Theme editor. Colour pickers have names; a colour with too little contrast is explained in text, not only by colour.
9. Preview or dry run (if open): the same checks as the public form.

## 4. Kiosk (tablet mode, `/kiosk`)
Open `/kiosk` in a private window.
1. Unpaired. The "Set up this kiosk" heading, the "Pairing code" box with its hint, the Pair button. A wrong code announces the error ("Couldn't pair this tablet.") as an alert, focus stays on the box. **must**
2. Paired. The form loads with the public-form behaviour (section 1).
3. After Submit. Expect: the thank-you is announced, and after the countdown ("Continue (5)") the form resets; NVDA announces that a new form is ready and focus goes to the top, not lost on a removed button. The countdown must not be read every second. **must**
4. Offline (turn Wi-Fi off). Expect: "Offline: answers are kept on this tablet" announced once; "1 answer waiting to send" announced when you submit; when back online the count drops and is announced politely.
5. "N answers couldn't be sent" is announced as a status and stays visible.
6. Unpaired from the Organisation page while open: "This tablet was unpaired. Ask for a new code." is announced.

## 5. Everywhere
- Tab never gets stuck (no keyboard trap) and the visible focus ring always shows where you are.
- Links say where they go ("View my response", not "click here").
- Images that carry meaning (question pictures) have a text description; decoration is silent.
- Nothing flashes more than three times a second; zoom to 200 percent keeps everything reachable.

## Record what you find
For each fail write the page, the line number above, what NVDA said and what it should have said (screenshot of the page if useful), and send them over. Fixes to the UI are done after you look at the list.
