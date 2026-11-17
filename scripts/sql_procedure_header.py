"""T-SQL header-only CREATE→ALTER normalization, preserving procedure body text.

The scanner accepts SQL trivia (including nested block comments) between keywords.
It never searches/replaces CREATE tokens inside comments, strings or the body.
"""
DECLARATIONS = """
 DECLARE @ddl_words TABLE(ordinal int PRIMARY KEY,start_pos int,end_pos int,word nvarchar(32));
 DECLARE @ddl_pos int,@ddl_limit int,@ddl_count int,@ddl_depth int,@ddl_start int,
  @ddl_word nvarchar(32),@ddl_first int,@ddl_finish int;
"""
NORMALIZE = """
 DELETE FROM @ddl_words;
 SELECT @ddl_pos=1,@ddl_limit=DATALENGTH(@next)/2,@ddl_count=0;
 WHILE @ddl_count<4
 BEGIN
  /* Skip SQL whitespace, BOM, line comments and nested block comments. */
  WHILE @ddl_pos<=@ddl_limit
  BEGIN
   IF UNICODE(SUBSTRING(@next,@ddl_pos,1)) IN (9,10,11,12,13,32,65279)
   BEGIN SET @ddl_pos+=1; CONTINUE; END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'--'
   BEGIN
    WHILE @ddl_pos<=@ddl_limit AND UNICODE(SUBSTRING(@next,@ddl_pos,1)) NOT IN (10,13) SET @ddl_pos+=1;
    CONTINUE;
   END;
   IF SUBSTRING(@next,@ddl_pos,2)=N'/*'
   BEGIN
    SET @ddl_depth=1; SET @ddl_pos+=2;
    WHILE @ddl_depth>0 AND @ddl_pos<=@ddl_limit
    BEGIN
     IF SUBSTRING(@next,@ddl_pos,2)=N'/*' BEGIN SET @ddl_depth+=1; SET @ddl_pos+=2; END
     ELSE IF SUBSTRING(@next,@ddl_pos,2)=N'*/' BEGIN SET @ddl_depth-=1; SET @ddl_pos+=2; END
     ELSE SET @ddl_pos+=1;
    END;
    IF @ddl_depth<>0 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
    CONTINUE;
   END;
   BREAK;
  END;
  SET @ddl_start=@ddl_pos;
  WHILE @ddl_pos<=@ddl_limit AND SUBSTRING(@next,@ddl_pos,1) COLLATE Latin1_General_100_BIN2 LIKE N'[A-Za-z]' SET @ddl_pos+=1;
  IF @ddl_pos=@ddl_start OR @ddl_pos-@ddl_start>32 THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
  SET @ddl_word=UPPER(SUBSTRING(@next,@ddl_start,@ddl_pos-@ddl_start));
  SET @ddl_count+=1;
  INSERT @ddl_words VALUES(@ddl_count,@ddl_start,@ddl_pos,@ddl_word);
  IF @ddl_word IN (N'PROC',N'PROCEDURE') BREAK;
 END;
 IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SET @ddl_finish=NULL; END
 ELSE IF @ddl_count=2 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=1; END
 ELSE IF @ddl_count=4 AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=1 AND word=N'CREATE')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=2 AND word=N'OR')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=3 AND word=N'ALTER')
  AND EXISTS(SELECT 1 FROM @ddl_words WHERE ordinal=4 AND word IN (N'PROC',N'PROCEDURE'))
 BEGIN SELECT @ddl_finish=end_pos FROM @ddl_words WHERE ordinal=3; END
 ELSE THROW 53720,'INTEGRATION_PROCEDURE_HEADER_INVALID',1;
 IF @ddl_finish IS NOT NULL
 BEGIN
  SELECT @ddl_first=start_pos FROM @ddl_words WHERE ordinal=1;
  SET @next=STUFF(@next,@ddl_first,@ddl_finish-@ddl_first,N'ALTER');
 END;
"""
SELF_TESTS = """
 /* Read-only header regression fixtures: normalize strings, never execute DDL. */
 DECLARE @ddl_fixtures TABLE(id int PRIMARY KEY,source nvarchar(max),expected nvarchar(max));
 INSERT @ddl_fixtures VALUES
 (1,N'CREATE PROCEDURE dbo.p AS SELECT ''CREATE PROCEDURE body'';',N'ALTER PROCEDURE dbo.p AS SELECT ''CREATE PROCEDURE body'';'),
 (2,N'-- CREATE PROCEDURE fake'+CHAR(13)+CHAR(10)+N'  create procedure dbo.p AS SELECT 1;',N'-- CREATE PROCEDURE fake'+CHAR(13)+CHAR(10)+N'  ALTER procedure dbo.p AS SELECT 1;'),
 (3,N'/* outer /* CREATE PROCEDURE fake */ end */'+CHAR(10)+N'CREATE'+CHAR(9)+N'PROC dbo.p AS SELECT 1;',N'/* outer /* CREATE PROCEDURE fake */ end */'+CHAR(10)+N'ALTER'+CHAR(9)+N'PROC dbo.p AS SELECT 1;'),
 (4,NCHAR(65279)+N'  CREATE OR ALTER PROCEDURE dbo.p AS SELECT 1;',NCHAR(65279)+N'  ALTER PROCEDURE dbo.p AS SELECT 1;'),
 (5,N'/* header */ ALTER PROCEDURE dbo.p AS SELECT 1;',N'/* header */ ALTER PROCEDURE dbo.p AS SELECT 1;'),
 (6,N'CREATE /* note */ OR -- note'+CHAR(10)+N'ALTER /* keep */ PROC dbo.p AS SELECT ''CREATE'';',N'ALTER /* keep */ PROC dbo.p AS SELECT ''CREATE'';');
 DECLARE @ddl_test int=1,@ddl_expected nvarchar(max);
 WHILE @ddl_test<=6
 BEGIN
  SELECT @next=source,@ddl_expected=expected FROM @ddl_fixtures WHERE id=@ddl_test;
 __NORMALIZE__
  IF DATALENGTH(@next)<>DATALENGTH(@ddl_expected) OR @next COLLATE Latin1_General_100_BIN2<>@ddl_expected COLLATE Latin1_General_100_BIN2
   THROW 53721,'INTEGRATION_HEADER_SELF_TEST_FAILED',1;
  SET @ddl_test+=1;
 END;
""".replace('__NORMALIZE__',NORMALIZE)
