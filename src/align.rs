use super::{Mode, Step};

type Pair<'a> = (Option<&'a Step>, Option<&'a Step>);

/// Suffix LCS lengths. Validation caps both dimensions at 1,000, so u16 fits.
fn suffixes(a: &[Step], b: &[Step]) -> Vec<u16> {
    let width = b.len() + 1;
    let mut table = vec![0; (a.len() + 1) * width];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            let k = i * width + j;
            table[k] = if a[i].tool == b[j].tool {
                1 + table[k + width + 1]
            } else {
                table[k + width].max(table[k + 1])
            };
        }
    }
    table
}

pub(super) fn pairs<'a>(a: &'a [Step], b: &'a [Step], mode: Mode) -> Vec<Pair<'a>> {
    let scores = match mode {
        Mode::Tool => Some(suffixes(a, b)),
        Mode::Index => None,
    };
    let mut rows = Vec::with_capacity(a.len() + b.len());
    let (mut i, mut j) = (0, 0);
    while let (Some(left), Some(right)) = (a.get(i), b.get(j)) {
        let (matched, remove) = if let Some(table) = &scores {
            let width = b.len() + 1;
            let k = i * width + j;
            // Match equal names immediately. On equal scores, remove first.
            (left.tool == right.tool, table[k + width] >= table[k + 1])
        } else {
            (left.index == right.index, left.index < right.index)
        };
        if matched {
            rows.push((Some(left), Some(right)));
            i += 1;
            j += 1;
        } else if remove {
            rows.push((Some(left), None));
            i += 1;
        } else {
            rows.push((None, Some(right)));
            j += 1;
        }
    }
    rows.extend(a[i..].iter().map(|step| (Some(step), None)));
    rows.extend(b[j..].iter().map(|step| (None, Some(step))));
    rows
}
