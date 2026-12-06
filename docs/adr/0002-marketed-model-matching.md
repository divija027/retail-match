---
status: accepted (supersedes ADR-0001)
---

# Match the marketed model: rules decide, a language model judges only what rules can't

Matching exact SKUs found almost nothing. Stores sell one TV as K-55S25BM2, K-55S25EM2 and K-55S25M2, and apparel listings rarely carry Amazon's codes. A match is therefore brand, marketed model, gender and the category's key attributes, with colour compared whenever both sides state one.

Code decides every hard fact: category, brand, gender, RAM, storage, screen size, two different specific colour names, and model codes that clash. Two codes clash when they share letters and a same-length number with different digits, such as M9166 (Chuck Taylor Ox) and M9160 (Hi). A language model sees only the listings that pass, and only to judge model and colour equivalence, for example whether "Sail" is "Off White" or "BRAVIA 2 II" is "BRAVIA 2M2". It can confirm a listing or reject them all; it never overrides a rule. Rules are explainable and testable. The model is small, cheap and noisy, so it gets the narrowest job, gives its reason before its answer, and is skipped when the rules already agree.

## Considered options

- **Exact SKU equality** (ADR-0001): precise, but it missed most listings the reviewers found.
- **Let the language model decide everything**: simpler code, but the answers drift between runs and can't be tested; a 27B model accepted generic Levi's tees as the 025.
