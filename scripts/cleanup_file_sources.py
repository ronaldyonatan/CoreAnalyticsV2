"""Remove expired one-time uploads; reusable references remain persistent."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'voice-auth-backend'))
from app.services.studio_file_sources import cleanup
if __name__=='__main__':print('expired_file_sources_removed='+str(cleanup()))
