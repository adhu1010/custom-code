# Problem 1: Reverse Vowels of a String
Difficulty: Easy
Mode: function
Function: reverseVowels
Tags: String, Two Pointers

Given a string s, reverse only all the vowels in the string and return it.
The vowels are 'a', 'e', 'i', 'o', and 'u', and they can appear in both lower and upper cases, more than once.

Starter Code:
```python
class Solution:
    def reverseVowels(self, s: str) -> str:
        # Write your Python 3 solution here
        pass
```

Sample Test Cases:
Example 1:
Input: s = "hello"
Output: "holle"

Example 2:
Input: s = "leetcode"
Output: "leotcede"

Hidden Test Cases:
Hidden Case 1:
Input: s = "aA"
Output: "Aa"

Hidden Case 2:
Input: s = "IceCreAm"
Output: "AceCreIm"

Hidden Case 3:
Input: s = "bcdfg"
Output: "bcdfg"

Constraints:
- 1 <= len(s) <= 3 * 10^5
- s consists of printable ASCII characters.

---

# Problem 2: Sum of N Integers (Stdin/Stdout)
Difficulty: Easy
Mode: stdin
Tags: Math, Competitive Programming

Read an integer n on the first line, followed by n space-separated integers on the second line. Print their total sum to stdout.

Starter Code:
```python
import sys

def main():
    data = sys.stdin.read().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1 + n]))
    print(sum(nums))

if __name__ == "__main__":
    main()
```

Sample Test Cases:
Example 1:
Input:
3
10 20 30
Output:
60

Example 2:
Input:
5
1 2 3 4 5
Output:
15

Hidden Test Cases:
Hidden Case 1:
Input:
4
-5 15 0 25
Output:
35

Hidden Case 2:
Input:
1
-42
Output:
-42

Constraints:
- 1 <= n <= 10^5
- -10^9 <= a[i] <= 10^9
