#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Makes the word lists in extension/words/, for the word suggestions.

    tools/make-words.py en SENTENCES.txt...  > extension/words/en.txt
    tools/make-words.py ar SENTENCES.txt...  > extension/words/ar.txt

The sentences are those of Mozilla Common Voice, which are in the public domain
(CC0 1.0), from https://github.com/common-voice/common-voice, folder server/data:

    en/sentence-collector.txt  en/wiki.en.rerun-2021-11.txt
    ar/sentence-collector.txt

The words that are used most come first. Each file counts the same, however long.
"""
import collections
import re
import sys

KEEP = 15000
# A word in fewer sentences than this is often a typing mistake or a rare name.
SEEN = 3

WORD = {
    'en': re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)*"),
    'ar': re.compile(r'[ء-غف-ي]+'),
}
# Vowel signs and the line that makes Arabic words longer. Nobody types them.
ARABIC_SIGNS = re.compile(r'[ؐ-ؚـً-ٰٟۖ-ۭ]')

# The sentences are from books and Wikipedia. These are words of chats and
# computers, which are rare there. They count as much as the word at this place.
EXTRA_PLACE = 400
EXTRA = {
    'en': """
        account android app apps ask awesome battery bluetooth browser bug button
        bye camera cannot chat check chrome click code computer confirm controller
        cool copy delete desktop download email emoji error everyone file files
        fix folder folders friend game games gaming google guys haha hello help
        hey hi install internet issue keyboard laptop later launcher link linux
        login lol maybe menu message mode monitor mouse music nice okay
        online open option page password paste phone photo picture please print
        problem program quick remove reply restart save screen screenshot scroll
        search send server settings share sorry steam stream tab test text thanks
        thank today tomorrow tonight type update upload version video wait wallpaper
        watch website weekend wifi window windows wow yeah yep yes yesterday youtube
        """,
    'ar': """
        أهلا مرحبا شكرا عفوا تمام طيب اليوم غدا أمس رسالة صورة فيديو ملف ملفات مجلد
        تحميل تنزيل تحديث تثبيت حذف نسخ لصق حفظ فتح إغلاق بحث إعدادات شاشة لوحة
        مفاتيح كمبيوتر حاسوب هاتف جوال تطبيق برنامج موقع رابط صفحة حساب إنترنت
        لعبة ألعاب مشكلة سؤال جواب مساعدة رجاء صباح مساء الخير السلام عليكم
        """,
}
# The sentences with these names were written as examples, thousands of times.
NAMES = {'en': {'Tom', 'Mary'}, 'ar': {'سامي', 'توم', 'ليلى', 'فاضل'}}
# Nothing to put in front of somebody who typed the first letters of another word.
RUDE = re.compile(r'(?i)^(fuck|shit|cunt|nigg|fagg|whore|slut|bitch|bastard|rape|rapist|'
                  r'porn|penis|vagina|cock(s|sucker)?$|dick(s|head)?$|anal$|anus|semen|retard|'
                  r'negro|arse|asshole|tits?$)')


def count(language, path):
    seen = collections.Counter()
    first = collections.Counter()
    with open(path, encoding='utf-8') as file:
        for line in file:
            line = line.replace('’', "'")
            if language == 'ar':
                line = ARABIC_SIGNS.sub('', line)
            words = WORD[language].findall(line)
            first.update(words[:1])
            seen.update(words[1:])
    # The first word of a sentence has a capital letter, which says nothing. It
    # counts as the way in which the word is written elsewhere.
    ways = {}
    for word, n in sorted(seen.items(), key=lambda item: (item[1], item[0])):
        ways[word.lower()] = word
    for word, n in first.items():
        seen[ways.get(word.lower(), word)] += n
    return seen


def main():
    language, *paths = sys.argv[1:]
    counts = [count(language, path) for path in paths]
    total = collections.Counter()
    for seen in counts:
        size = sum(seen.values())
        for word, n in seen.items():
            total[word] += n / size
    number = sum(counts, collections.Counter())

    # One way to write each word: the one that is used most.
    ways = collections.defaultdict(list)
    for word in total:
        ways[word.lower()].append(word)
    best = {}
    for lower, words in ways.items():
        if sum(number[word] for word in words) < SEEN or RUDE.match(lower):
            continue
        word = max(words, key=lambda w: (total[w], w))
        # Titles and headings are not the normal way to write a word.
        if lower in words and total[lower] > total[word] / 4:
            word = lower
        if len(lower) == 1 and language == 'en' and lower not in 'ai':
            continue
        if word in NAMES[language]:
            continue
        best[word] = sum(total[w] for w in words)

    order = sorted(best, key=lambda w: (-best[w], w))
    least = best[order[EXTRA_PLACE]]
    for word in EXTRA[language].split():
        best[word] = max(best.get(word, 0), least)
    order = sorted(best, key=lambda w: (-best[w], w))[:KEEP]

    print('# Made by tools/make-words.py from the sentences of Mozilla Common Voice.')
    print('# SPDX-License-Identifier: CC0-1.0')
    print('\n'.join(order))


main()
