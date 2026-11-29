"""Groq gets a shorter prompt unless the message needs the long sections."""
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT); sys.path.append(os.path.join(HERE, "stubs"))
os.environ.update({"BETA_PASSWORD": "x", "SECRET_KEY": "k"})
import beta_agent as b
t = b.BETA_PROMPT; ok = True
def chk(n, c):
    global ok; ok = ok and c; print(("PASS " if c else "FAIL ") + n)
plain = b._groq_lite_prompt(t, "what is the capital of France")
chk("plain question drops the long sections", len(plain) < len(t) - 2500 and "Previews: " not in plain and "Voice-overs: " not in plain)
chk("core parts stay", "Files: " in plain and "You are B.E.T.A" in plain and "small phone screen" in plain)
chk("a 3D request keeps Previews", "Previews: " in b._groq_lite_prompt(t, "make me a 3d game"))
chk("a voice-over request keeps Voice-overs", "Voice-overs: " in b._groq_lite_prompt(t, "add a voice-over"))
sys.exit(0 if ok else 1)
