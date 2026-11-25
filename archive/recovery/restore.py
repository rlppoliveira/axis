"""One-time recovery of indentation from the original pasted app.py.

Ranges refer to lines in app.original.txt and were reviewed against control flow.
Keep the untouched input beside this script for auditing the recovery.
"""
import io
import re
import tokenize
from pathlib import Path

root = Path(__file__).resolve().parent
source = (root / 'app.original.txt').read_text(encoding='utf-8-sig')
# Email paste expanded escaped newlines inside ordinary string literals.
# Preserve physical line numbers for the reviewed block ranges below.
fixed = []
quote = None
triple = False
index = 0
while index < len(source):
    char = source[index]
    if quote:
        if char == '\\':
            fixed.append(source[index:index+2])
            index += 2
            continue
        if triple and source[index:index+3] == quote * 3:
            fixed.append(quote * 3)
            quote = None
            index += 3
            continue
        if not triple and char == quote:
            quote = None
        elif not triple and char == '\n':
            fixed.append('\\n\\\n')
            index += 1
            continue
    elif char in {'"', "'"}:
        quote = char
        triple = source[index:index+3] == char * 3
        if triple:
            fixed.append(char * 3)
            index += 3
            continue
    fixed.append(char)
    index += 1
source = ''.join(fixed)
lines = source.splitlines()
statements = []
current = []
for token in tokenize.generate_tokens(io.StringIO(source).readline):
    if token.type in {tokenize.ENCODING, tokenize.INDENT, tokenize.DEDENT, tokenize.NL, tokenize.COMMENT, tokenize.ENDMARKER}:
        continue
    if token.type == tokenize.NEWLINE:
        if current:
            statements.append(current)
        current = []
    else:
        current.append(token)

# Header start -> last physical line of its body. Single-statement bodies
# are derived from tokens; compound bodies must be specified explicitly.
ends = {
    168:203,170:173,175:177,179:181,182:191,196:202,204:207,
    229:241,254:264,283:285,296:302,309:324,310:323,313:316,320:323,
    330:341,351:362,364:375,413:418,420:427,431:437,442:478,
    490:495,496:498,506:508,514:517,547:550,563:575,569:575,580:585,
    601:605,607:635,611:616,642:653,660:666,687:697,718:730,
    733:767,735:760,737:739,741:754,748:754,755:760,763:766,
    799:813,828:834,839:841,861:893,889:892,908:910,923:928,936:940,
    948:956,949:956,961:980,969:971,981:1007,984:1004,987:991,989:991,
    1002:1004,1005:1007,1008:1010,1011:1013,1015:1017,
    1096:1103,1114:1122,1116:1120,1128:1145,1179:1187,
    1221:1231,1232:1244,1234:1242,1256:1258,
    1285:1297,1288:1297,1290:1295,1332:1338,
    1371:1384,1374:1382,1375:1382,1376:1382,1378:1381,
    1385:1394,1388:1392,1389:1392,1402:1411,1405:1408,
    1428:1458,1445:1451,1453:1458,1464:1477,1465:1477,1467:1470,1471:1477,
    1485:1488,1513:1558,1541:1546,1547:1558,1549:1552,1553:1557,
    1559:1608,1574:1577,1575:1577,1581:1607,1583:1604,1599:1604,1613:1616,
    1642:1652,1729:1742,1756:1785,1832:1835,1836:1847,1837:1847,1859:1864,
    1865:1878,1869:1878,1904:1913,1909:1911,1914:1917,1924:1956,
    1957:1964,1966:1969,1977:1982,1980:1982,2037:2055,2060:2066,
    2095:2120,2105:2111,2115:2119,2145:2186,2167:2169,2172:2174,2176:2178,2179:2181,
    2212:2229,2214:2229,2221:2227,2232:2238,2239:2247,2249:2329,
    2274:2276,2277:2279,2282:2285,2286:2288,2295:2297,2303:2306,
    2310:2313,2315:2317,2318:2320,2331:2342,2351:2353,2354:2356,
    2359:2418,2361:2369,2366:2369,2370:2375,2372:2375,2384:2414,
    2419:2423,2441:2463,2445:2462,2450:2461,2503:2509,2525:2533,
    2549:2571,2563:2569,2581:2618,2597:2615,2638:2646,
    2659:2668,2681:2689,2755:2797,2784:2786,2813:2841,2823:2833,2848:2850,
    2873:2876,2923:2930,2935:2943,2938:2940,2948:2961,
    2988:2994,3010:3017,3058:3072,3076:3083,3088:3099,3091:3096,3102:3107,
    3126:3129,3130:3133,3134:3137,3139:3144,3154:3160,3183:3197,3206:3217,
    3226:3249,3233:3249,3253:3262,3254:3262,3263:3268,3264:3266,
    3275:3280,3278:3280,3281:3283,
}

def restore():
    levels = [0] * len(lines)
    nested = {961,1485,3263}
    top = [s for s in statements if s[0].string == 'def' and s[0].start[0] not in nested]
    boundaries = [s[0].start[0] for s in statements if s[0].string == '@'] + [3292]
    for pos, statement in enumerate(statements):
        if statement[-1].string != ':' or statement[0].string not in {'def','if','elif','else','try','except','finally','with','while','for'}:
            continue
        start = statement[0].start[0]
        body_start = statement[-1].end[0] + 1
        if statement[0].string == 'def' and start not in nested:
            end = min([s[0].start[0] for s in top if s[0].start[0] > start] + [b for b in boundaries if b > start] + [len(lines)+1])-1
        else:
            end = ends.get(start, statements[pos+1][-1].end[0])
        for lineno in range(body_start,end+1):
            levels[lineno-1] += 1
    output = '\n'.join('    '*levels[i]+line if line else '' for i,line in enumerate(lines))+'\n'
    output = re.sub(r'\\n\\\n[ ]*', r'\\n', output)
    output = output.replace('[A-Z][A-Z0-9_]-', '[A-Z][A-Z0-9_]*-')
    output = output.replace('COUNT()', 'COUNT(*)')
    output = output.replace('{project, "mode":', '{**project, "mode":')
    output = output.replace('issue_properties(fields),', '**issue_properties(fields),')
    output = output.replace('{heading, "paragraphs":', '{**heading, "paragraphs":')
    output = output.replace('["Updated:", desired_sections]', '["Updated:", *desired_sections]')
    output = output.replace('[text or "", evidence]', '[text or "", *evidence]')
    output = output.replace('[outcomes, carried_items]', '[*outcomes, *carried_items]')
    output = output.replace('r"?|', 'r"\\?|')
    for name in ('outcome', 'note', 'version', 'draft'):
        output = output.replace('{'+name+', "', '{**'+name+', "')
    output = output.replace('"type": "string", ({"enum":', '"type": "string", **({"enum":')
    output = output.replace('^S[1-9][0-9]$', '^S[1-9][0-9]*$')
    output = output.replace('NPW access.?ticketing process.', 'NPW access.*?ticketing process.')
    output = output.replace('    requirements,\n', '    *requirements,\n')
    output = output.replace('    (section.get("text", "") for section in sections),', '    *(section.get("text", "") for section in sections),')
    output = output.replace('    (paragraph.get("text", "") for section in sections for paragraph in section.get("paragraphs", [])),', '    *(paragraph.get("text", "") for section in sections for paragraph in section.get("paragraphs", [])),')
    output = output.replace('{related_issue(', '{**related_issue(')
    output = output.replace('), issue_properties(selected_fields)}', '), **issue_properties(selected_fields)}')
    output = output.replace('    issue_properties(detail.get("fields") or {})}', '    **issue_properties(detail.get("fields") or {})}')
    # The paste dropped zero-or-more quantifiers and literal-dot escapes.
    output = re.sub(r'\\s(?![+*?{])', r'\\s*', output)
    output = output.replace(r'(\d+).(\d+)', r'(\d+)\.(\d+)')
    output = output.replace(r'\d+.\d+', r'\d+\.\d+')
    output = output.replace(r'footer\d+.xml', r'footer\d+\.xml')
    output = re.sub(r'^Roberto Oliveira \|.*$', '', output, flags=re.MULTILINE)
    (root.parent / 'app.py').write_text(output, encoding='utf-8')

if __name__ == '__main__':
    restore()
