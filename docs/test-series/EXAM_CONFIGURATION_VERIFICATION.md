# Exam configuration verification checklist (BITSAT, JEE Main, COMEDK)

**Status on 20 Dec 2026: no exam configuration is verified.** BITSAT and JEE Main exist only as
*reference* drafts typed in from the platform brief. COMEDK has no configuration at all. Until a
configuration is verified, the admin screens label it **Requires verification**, and tests built
from it ask for confirmation before publishing.

The software enforces these rules. They cannot be skipped from the admin screens:

- A configuration can be marked **Verified** only when an official source is recorded with it.
- A configuration can be **published** only when it is Verified and has its source.
- A **separate bonus timer** can only be switched on for a Verified configuration (configuration or test).
- Changing a configuration never changes tests that are already published or attempts already taken.

## Who does this and how

1. Download the **current year's** official document. Use only the sources listed under
   each exam. Coaching sites, news articles and older brochures do not count as evidence.
2. Compare every row in the exam's table below with the document. Fill in the **Official value** and
   **Page / section** columns.
3. If every row matches, or once the configuration has been corrected to match, an administrator opens
   **Exam Categories → Advanced tools → Exam configuration library**. They then:
   - set Verification to *Verified*;
   - fill **Source**, for example `BITSAT-2027 Admission Brochure (bitsadmission.com), section 4.2, p. 9, downloaded 12 Jan 2027`;
   - put the reviewer's name and the check date in **Note**.
4. A second person checks the filled table before the configuration is published.
5. Keep the downloaded document (PDF) with the release records.

If any row cannot be confirmed from the official document, leave the configuration **Unverified**.

---

## BITSAT: "BITSAT (reference)" (Draft, Unverified)

Official source: the BITSAT Admission Brochure / Information Brochure for the exam year, published
on **bitsadmission.com** (BITS Pilani admissions).

| # | Item | Reference value now in the system | Official value | Page / section | OK? |
|---|------|-----------------------------------|----------------|----------------|-----|
| 1 | Exam duration | 180 minutes, one timer | | | |
| 2 | Physics questions | 30 | | | |
| 3 | Chemistry questions | 30 | | | |
| 4 | Mathematics questions | 40 | | | |
| 5 | English Proficiency + Logical Reasoning | 30 in **one** section "English & Logical Reasoning" | | | |
| 6 | Split of item 5 (if the brochure gives one) | not modelled | | | |
| 7 | Total main questions / marks | 130 / 390 | | | |
| 8 | Question type | single-answer MCQ only | | | |
| 9 | Marking (correct / wrong / blank) | +3 / −1 / 0 | | | |
| 10 | Navigation | free (any question, any order) | | | |
| 11 | Bonus questions: number | 12 (4 Physics, 4 Chemistry, 4 Mathematics) | | | |
| 12 | Bonus: when available | only after **all 130** main questions are answered | | | |
| 13 | Bonus: main answers after opting in | locked; no return to main questions | | | |
| 14 | Bonus: marking | same as main (+3 / −1) | | | |
| 15 | Bonus: separate timer? | **No**, shares the 180-minute timer (kept OFF) | | | |
| 16 | Auto-submit at time end | yes | | | |

Points most likely to need correction:
- Items 5 and 6. The reference merges English and Logical Reasoning into one section. If the brochure
  gives separate counts, the configuration needs two sections.
- Items 11–15 (bonus rules). Item 15 must stay **off** unless the brochure explicitly describes a
  separate bonus time limit.

## JEE Main (Paper 1, B.E./B.Tech): "JEE Main (reference)" (Draft, Unverified)

Official source: the NTA **Information Bulletin** for the session, on **jeemain.nta.nic.in**
(National Testing Agency).

| # | Item | Reference value now in the system | Official value | Page / section | OK? |
|---|------|-----------------------------------|----------------|----------------|-----|
| 1 | Exam duration | 180 minutes, one timer | | | |
| 2 | Subjects | Physics, Chemistry, Mathematics | | | |
| 3 | Questions per subject | 25 (20 MCQ + 5 numerical) | | | |
| 4 | Total questions / marks | 75 / 300 | | | |
| 5 | Numerical questions: all compulsory, or "attempt any N of M"? | all 5 compulsory (no choice modelled) | | | |
| 6 | MCQ marking (correct / wrong / blank) | +4 / −1 / 0 | | | |
| 7 | **Numerical marking (correct / wrong / blank)** | **+4 / 0 / 0** | | | |
| 8 | Numerical answer format (integer only? decimals? rounding) | any number, exact match | | | |
| 9 | Navigation | free | | | |
| 10 | Section timing | none | | | |
| 11 | Bonus questions | none | | | |

Point most likely to need correction:
- **Item 7.** The reference value (no negative mark for a wrong numerical answer) comes from the
  platform brief. Recent sessions are reported to apply **−1 to wrong numerical answers as well**.
  This is unconfirmed: check it in the current Information Bulletin before verifying.
- Item 8, the answer format, decides the numerical tolerance and rounding settings.

## COMEDK UGET: no configuration (keep it that way until checked)

Official source: the COMEDK UGET **Information Brochure** for the exam year, on **comedk.org**.

No values are entered in the system and none are suggested here. Collect these from the brochure.
The configuration is then created as a draft, checked by a second person and marked Verified with
its source.

| # | Item | Official value | Page / section |
|---|------|----------------|----------------|
| 1 | Exam duration and number of timers | | |
| 2 | Subjects and questions per subject | | |
| 3 | Question type(s) | | |
| 4 | Marking: correct / wrong / unanswered | | |
| 5 | Navigation rules (free / section-wise) | | |
| 6 | Section time limits, if any | | |
| 7 | Bonus or optional questions, if any | | |
| 8 | Total marks | | |

The existing COMEDK series keep working. Until a configuration exists, new COMEDK tests can only be
*custom tests*, and a marking scheme must be chosen for them in the test builder before publishing.

---

## After verification

- Set the verified configuration as the category default: **Exam Categories → Settings**.
- Tests already published keep the configuration they were published with. To move a test to the
  verified version, re-publish it from the test builder. Earlier attempts and their scores do not change.
- Only switch on a separate bonus timer if the verified BITSAT brochure requires it. The software
  refuses it on anything unverified.
