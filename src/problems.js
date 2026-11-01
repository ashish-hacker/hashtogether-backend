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
];

export const courseSequence = [
  ...problems.map(({ id, title, order, objective }) => ({ id, title, order, objective, available: true })),
  { id: 'first-unique-character', title: 'First Unique Character', order: 3, objective: 'Count frequencies before selecting a unique value.', available: false },
  { id: 'inventory-reconciliation', title: 'Inventory Reconciliation', order: 4, objective: 'Transfer frequency-map reasoning to inventory differences without hints.', available: false },
];

export function getProblem(id) {
  return problems.find((problem) => problem.id === id);
}

export function publicProblem(problem) {
  const { tests, hints, referenceSolution, ...content } = problem;
  void hints;
  void referenceSolution;
  return { ...content, samples: tests.filter((test) => test.visible), hiddenTestCount: tests.filter((test) => !test.visible).length };
}
