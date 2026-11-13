import { afterEach } from 'vitest';
import { runJournalStoreContract } from '@zcode/dynamic-workflow/testing';
import { SqliteJournal } from '../src/journal/sqlite.js';
const opened:SqliteJournal[]=[];
afterEach(()=>{for(const journal of opened.splice(0))journal.close();});
runJournalStoreContract(()=>{const journal=new SqliteJournal(':memory:');opened.push(journal);return journal;});
