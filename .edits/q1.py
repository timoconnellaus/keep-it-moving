p='factory/cmd-queue.mjs'; s=open(p).read()
a=s.index('  add(f) {\n    const s = load();\n')
b=s.index('''    s.items[item.id] = item;
    save(s);
    console.log(print(item, stagePlan(s).waits[item.id]));
  },
''')
body=s[a+len('  add(f) {\n    const s = load();\n'):b]
tail_len=len('''    s.items[item.id] = item;
    save(s);
    console.log(print(item, stagePlan(s).waits[item.id]));
  },
''')
# dedent body by 2
lines=body.split('\n')
ded='\n'.join(l[2:] if l.startswith('  ') else l for l in lines)
func='''// `factory add`'s work on the state `s` (changed in place, not saved): the new item, or an Error
// whose message is the refusal, in the owner's words. The retro's issue action adds its fix issue
// through this too (cmd-records.mjs, retro).
export function addItem(s, f) {
'''+ded+'''  s.items[item.id] = item;
  return item;
}

'''
s=s[:a]+'''  add(f) {
    const s = load();
    const item = addItem(s, f);
    save(s);
    console.log(print(item, stagePlan(s).waits[item.id]));
  },
'''+s[b+tail_len:]
k=s.index('export const queueCommands')
s=s[:k]+func+s[k:]
open(p,'w').write(s)
