const duplicateReference = `import json
import sys

def solve(numbers: list[int]) -> bool:
    seen = set()
    for number in numbers:
        if number in seen:
            return True
        seen.add(number)
    return False

print(json.dumps(solve(json.load(sys.stdin))))
`;

const twoSumReference = `import json
import sys

def solve(numbers: list[int], target: int) -> list[int]:
    seen = {}
    for index, number in enumerate(numbers):
        complement = target - number
        if complement in seen:
            return [seen[complement], index]
        seen.setdefault(number, index)
    return []

data = json.load(sys.stdin)
print(json.dumps(solve(data["numbers"], data["target"])))
`;

export const problems = [
  {
    id: 'duplicate-detection',
    order: 1,
    title: 'Duplicate Detection',
    difficulty: 'Warm-up',
    topic: 'Hash maps and sets',
    objective: 'Recognize when remembering previously seen values avoids repeated searches.',
    statement: 'Given a list of integers, return True if any value appears more than once; otherwise return False.',
    inputFormat: 'One JSON array of integers on standard input, parsed into numbers: list[int] in Python.',
    outputFormat: 'Return a Python bool (True or False) from solve. The starter writes one JSON boolean (true or false) to standard output.',
    constraints: ['0 <= length <= 10,000', 'Each integer is between -1,000,000,000 and 1,000,000,000.'],
    starterCode: `import json
import sys

def solve(numbers: list[int]) -> bool:
    """Return True if any number repeats; otherwise return False."""
    raise NotImplementedError("Write your approach here")

# Keep this I/O code: json.dumps converts Python True/False to JSON true/false.
print(json.dumps(solve(json.load(sys.stdin))))
`,
    tests: [
      { name: 'Repeated value', stdin: '[1,2,3,1]\n', expected: 'true', visible: true, explanation: 'The value 1 appears twice.' },
      { name: 'All distinct', stdin: '[1,2,3,4]\n', expected: 'false', visible: true, explanation: 'Every value is different.' },
      { name: 'Empty input', stdin: '[]\n', expected: 'false', visible: false },
      { name: 'One element', stdin: '[7]\n', expected: 'false', visible: false },
      { name: 'Negative repeated value', stdin: '[-5,0,9,-5]\n', expected: 'true', visible: false },
      { name: 'Zero repeated', stdin: '[0,0]\n', expected: 'true', visible: false },
      { name: 'Large distinct values', stdin: '[-1000000000,1000000000,0]\n', expected: 'false', visible: false },
      { name: 'Long input', stdin: `${JSON.stringify([...Array.from({ length: 10000 }, (_, index) => index - 5000)])}\n`, expected: 'false', visible: false },
    ],
    hints: [
      'What information about earlier values would help you decide whether the current value is repeated?',
      'A set remembers distinct values and supports membership checks without scanning the whole prefix.',
      'Walk through the list. Check membership before inserting each value, and stop when you find a repeat.',
    ],
    referenceSolution: duplicateReference,
  },
  {
    id: 'two-sum',
    order: 2,
    title: 'Two Sum',
    difficulty: 'Practice',
    topic: 'Hash maps',
    objective: 'Use a complement lookup to connect each value to an earlier value.',
    statement: 'Return the indices of two different elements whose values sum to target. Scan second indices from left to right; return the first matching pair, using the earliest matching first index. If there is no pair, return an empty list.',
    inputFormat: 'One JSON object with "numbers" and "target", parsed into numbers: list[int] and target: int in Python.',
    outputFormat: 'Return list[int] from solve: [first_index, second_index] using zero-based indices, or [] if no pair exists. The starter writes the list as a JSON array to standard output.',
    constraints: ['0 <= length <= 10,000', 'Values and target are between -1,000,000,000 and 1,000,000,000.', 'An element cannot be paired with itself.'],
    starterCode: `import json
import sys

def solve(numbers: list[int], target: int) -> list[int]:
    """Return two zero-based indices, or [] if no matching pair exists."""
    raise NotImplementedError("Write your approach here")

# Keep this JSON input/output code unchanged.
data = json.load(sys.stdin)
print(json.dumps(solve(data["numbers"], data["target"])))
`,
    tests: [
      { name: 'Complement pair', stdin: '{"numbers":[2,7,11,15],"target":9}\n', expected: '[0,1]', visible: true, explanation: '2 + 7 = 9, at indices 0 and 1.' },
      { name: 'Pair away from the start', stdin: '{"numbers":[3,2,4],"target":6}\n', expected: '[1,2]', visible: true, explanation: '2 + 4 = 6, at indices 1 and 2.' },
      { name: 'Repeated values', stdin: '{"numbers":[3,3],"target":6}\n', expected: '[0,1]', visible: false },
      { name: 'No self-pair', stdin: '{"numbers":[3],"target":6}\n', expected: '[]', visible: false },
      { name: 'Empty input', stdin: '{"numbers":[],"target":0}\n', expected: '[]', visible: false },
      { name: 'Negative complement', stdin: '{"numbers":[-3,4,3,90],"target":0}\n', expected: '[0,2]', visible: false },
      { name: 'No solution', stdin: '{"numbers":[1,2,5],"target":20}\n', expected: '[]', visible: false },
      { name: 'Earliest second index', stdin: '{"numbers":[1,4,2,3],"target":5}\n', expected: '[0,1]', visible: false },
      { name: 'Earliest first index', stdin: '{"numbers":[2,2,7],"target":9}\n', expected: '[0,2]', visible: false },
      { name: 'Zeros', stdin: '{"numbers":[0,0],"target":0}\n', expected: '[0,1]', visible: false },
      { name: 'Long input', stdin: `${JSON.stringify({ numbers: Array.from({ length: 10000 }, (_, index) => index), target: 19997 })}\n`, expected: '[9998,9999]', visible: false },
    ],
    hints: [
      'For the current number, what value would complete the target sum?',
      'Remember earlier numbers and their indices in a dictionary. Look up target minus the current number.',
      'Check the complement before recording the current number. Keep the earliest index for each value.',
    ],
    referenceSolution: twoSumReference,
  },
  {
    id: 'first-unique-character', order: 3, title: 'First Unique Character',
    difficulty: 'Practice', topic: 'Hash maps',
    objective: 'Separate frequency counting from order-sensitive selection.',
    statement: 'Given a string of lowercase English letters, return the zero-based index of its first character that occurs exactly once. Return -1 if no character is unique.',
    inputFormat: 'One JSON string, parsed into text: str in Python.',
    outputFormat: 'Return an int from solve: the first unique index, or -1. The starter writes one JSON integer.',
    constraints: ['0 <= length <= 10,000', 'Only lowercase English letters a-z.'],
    starterCode: `import json
import sys

def solve(text: str) -> int:
    """Return the first unique character's index, or -1."""
    raise NotImplementedError("Write your approach here")

print(json.dumps(solve(json.load(sys.stdin))))
`,
    tests: [
      { name: 'Unique at the start', stdin: '"leetcode"\n', expected: '0', visible: true, explanation: 'l occurs once and is the first character.' },
      { name: 'Unique after repeats', stdin: '"loveleetcode"\n', expected: '2', visible: true, explanation: 'l and o repeat; v at index 2 occurs once.' },
      { name: 'No unique character', stdin: '"aabb"\n', expected: '-1', visible: false },
      { name: 'Empty string', stdin: '""\n', expected: '-1', visible: false },
      { name: 'Single character', stdin: '"z"\n', expected: '0', visible: false },
      { name: 'Unique at the end', stdin: '"aabbc"\n', expected: '4', visible: false },
      { name: 'Nonadjacent repeats', stdin: '"abacbd"\n', expected: '3', visible: false },
      { name: 'Long repeated prefix', stdin: `${JSON.stringify('a'.repeat(9999) + 'b')}\n`, expected: '9999', visible: false },
    ],
    hints: [
      'Seeing a character once so far does not tell you whether it appears again later. What should you learn before choosing?',
      'A frequency dictionary can count all occurrences. Then examine the original string in its original order.',
      'Use one pass to count and a second indexed pass to find the first count of one. If none exists, return -1.',
    ],
    referenceSolution: `import json
import sys

def solve(text: str) -> int:
    counts = {}
    for character in text:
        counts[character] = counts.get(character, 0) + 1
    for index, character in enumerate(text):
        if counts[character] == 1:
            return index
    return -1

print(json.dumps(solve(json.load(sys.stdin))))
`,
  },
  {
    id: 'inventory-reconciliation', order: 4, title: 'Inventory Reconciliation',
    difficulty: 'Hint-free transfer', topic: 'Hash maps', assessment: 'transfer',
    objective: 'Transfer frequency-map reasoning to a new inventory context without authored hints.',
    statement: 'Two lists describe expected and observed inventory, one item name per unit. Return an object containing every item with a nonzero count difference: observed count minus expected count. Positive means surplus; negative means missing. Omit balanced items. Object key order does not matter.',
    inputFormat: 'One JSON object with "expected" and "observed", parsed into two list[str] arguments.',
    outputFormat: 'Return dict[str, int] from solve. The starter writes one JSON object.',
    constraints: ['Each list has 0 to 10,000 items, with at most 100 distinct names across both lists.', 'Names contain 1 to 40 lowercase English letters, digits, or hyphens.', 'Order within each input list does not matter.'],
    starterCode: `import json
import sys

def solve(expected: list[str], observed: list[str]) -> dict[str, int]:
    """Return observed-minus-expected count differences, omitting zeros."""
    raise NotImplementedError("Write your approach here")

data = json.load(sys.stdin)
print(json.dumps(solve(data["expected"], data["observed"])))
`,
    tests: [
      { name: 'Surplus and missing units', stdin: '{"expected":["bolt","bolt","nut"],"observed":["bolt","nut","nut"]}\n', expected: '{"bolt":-1,"nut":1}', visible: true, explanation: 'One bolt is missing and one nut is extra.' },
      { name: 'Balanced inventory', stdin: '{"expected":["pen","book"],"observed":["book","pen"]}\n', expected: '{}', visible: true, explanation: 'Order differs but both item counts match.' },
      { name: 'Both empty', stdin: '{"expected":[],"observed":[]}\n', expected: '{}', visible: false },
      { name: 'Only missing', stdin: '{"expected":["box","box"],"observed":[]}\n', expected: '{"box":-2}', visible: false },
      { name: 'Only surplus', stdin: '{"expected":[],"observed":["box","box"]}\n', expected: '{"box":2}', visible: false },
      { name: 'Disjoint inventories', stdin: '{"expected":["a","a"],"observed":["b","b","b"]}\n', expected: '{"a":-2,"b":3}', visible: false },
      { name: 'Balanced item omitted', stdin: '{"expected":["a","b","b"],"observed":["a","b","c"]}\n', expected: '{"b":-1,"c":1}', visible: false },
      { name: 'Names are keys', stdin: '{"expected":["part-1","part-1","part2"],"observed":["part2","part-1"]}\n', expected: '{"part-1":-1}', visible: false },
      { name: 'Large counts', stdin: `${JSON.stringify({ expected: Array(10000).fill('part'), observed: Array(9999).fill('part') })}\n`, expected: '{"part":-1}', visible: false },
    ],
    hints: [],
    referenceSolution: `import json
import sys

def solve(expected: list[str], observed: list[str]) -> dict[str, int]:
    difference = {}
    for item in expected:
        difference[item] = difference.get(item, 0) - 1
    for item in observed:
        difference[item] = difference.get(item, 0) + 1
    return {item: count for item, count in difference.items() if count != 0}

data = json.load(sys.stdin)
print(json.dumps(solve(data["expected"], data["observed"])))
`,
  },
];

const characterProblem = problems.find((problem) => problem.id === 'first-unique-character');
const numberProblem = {
  ...characterProblem, id: 'study-first-unique-number', studyOnly: true, title: 'First Unique Number',
  statement: 'Given a list of integers, return the zero-based index of its first value that occurs exactly once. Return -1 if no value is unique.',
  inputFormat: 'One JSON array of integers, parsed into numbers: list[int] in Python.',
  constraints: ['0 <= length <= 10,000', 'Each value is an integer from 0 to 25.'],
  hints: [
    'How could you distinguish values that occur once from values that repeat?',
    'Count each value in a dictionary, then scan the original list in order.',
    'Use one pass for counts and another for the earliest index whose value has count one. Return -1 if none exists.',
  ],
  starterCode: `import json
import sys

def solve(numbers: list[int]) -> int:
    """Return the first unique value's index, or -1."""
    raise NotImplementedError("Write your approach here")

print(json.dumps(solve(json.load(sys.stdin))))
`,
  referenceSolution: `import json
import sys

def solve(numbers: list[int]) -> int:
    counts = {}
    for number in numbers:
        counts[number] = counts.get(number, 0) + 1
    for index, number in enumerate(numbers):
        if counts[number] == 1:
            return index
    return -1

print(json.dumps(solve(json.load(sys.stdin))))
`,
  tests: characterProblem.tests.map((test) => ({
    ...test,
    stdin: `${JSON.stringify([...JSON.parse(test.stdin)].map((letter) => letter.charCodeAt(0) - 97))}\n`,
    explanation: test.visible ? 'Choose the earliest value occurring exactly once, preserving input order.' : undefined,
  })),
};

export const courseSequence = [
  ...problems.map(({ id, title, order, objective }) => ({ id, title, order, objective, available: true })),
];

export function getProblem(id) {
  return id === numberProblem.id ? numberProblem : problems.find((problem) => problem.id === id);
}

export function publicProblem(problem) {
  const { tests, hints, referenceSolution, ...content } = problem;
  void referenceSolution;
  return { ...content, hintCount: hints.length, samples: tests.filter((test) => test.visible), hiddenTestCount: tests.filter((test) => !test.visible).length };
}
