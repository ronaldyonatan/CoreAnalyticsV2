alter procedure [dbo].[spInvoiceAR](                 
    @Mode int,                 
    @GuarantorID varchar(50) = '',                 
    @InvoiceNo varchar(30) = '',                 
    @UserID varchar(100) = '' ,           
    @Response varchar(max) = '',            
    @ResponseMessage varchar(max) = '',           
    @NoVirtualAccount varchar(100) = ''           
)                 
                         
as                 
                         
set nocount on                 
                         
--declare                  
--@Mode int=2,                 
-- @GuarantorID varchar(50) = '0000000002',                 
-- @InvoiceNo varchar(30) = 'AR-KDY/2021/11/01/0032',                 
-- @UserID varchar(100) = 'ricky'                 
                         
if @Mode = 1                 
begin                 
    declare @Ada bit                 
                         
    select bankid                   
    from bank                  
    where IsPaymentARBank = 1                 
    union                  
    select GuarantorID                 
    from bridgeGuarantorvirtualaccountNew a                 
    inner join appparameter b on b.parameterID = 'HealthcareID' and parameterValue = healthcareID                 
    where Guarantorid = @GuarantorID                 
end                 
                         
if @Mode = 2                 
begin                 
    begin try                 
        begin tran                 
                         
        Declare @COAPiutangDalamProses int, @Valid int, @Pesan varchar(100), @JournalCode varchar(10),                  
            @TransactionNumber varchar(10), @GuarantorName varchar(200)                 
                                 
        select @COAPiutangDalamProses = 0, @Valid = 1, @Pesan = ''                 
                                 
        select @COAPiutangDalamProses =  b.chartofaccountid ,                 
            @GuarantorName = case when a.srReceivableType = '01' then GuarantorName when a.srReceivableType = '02' then 'PRIBADI' end                 
        from invoices a                 
        left join guarantor b                 
            on b.guarantorid = a.guarantorID                 
        where InvoiceNo = @InvoiceNo                 
            and IsApproved = 1                 
            and IsVoid = 0                 
            and a.srReceivableType = '01'                 
                                     
        if  @COAPiutangDalamProses = 0                 
        begin                 
            select @Valid = 0, @Pesan = 'Invoice tidak valid. (COA tidak ditemukan / proses approval gagal)'                 
        end                 
        else                 
        begin                 
            select c.Chartofaccountid, b.PaymentNo, b.PatientName, b.Amount                 
            into #temp                 
            from invoices a                 
            left join InvoicesItem b                 
                on b.InvoiceNo = a.InvoiceNo                 
            left join PaymentType c                 
                on c.SRPaymentTypeID = case when a.srReceivableType = '01' then 'PaymentType-004' when a.srReceivableType = '02' then 'PaymentType-003' end                 
            where a.InvoiceNo = @InvoiceNo                 
                and IsApproved = 1                 
                and IsVoid = 0                 
                and convert(varchar(6),b.PaymentDate,112) >= '201709'                  
                                 
            select @Valid = count(*) from #temp                 
                                 
            if @Valid != 0                 
            begin                  
                select @JournalCode = 'IP' + right(convert(varchar(8),getdate(),112),6), @TransactionNumber = right(1000000 + isnull(cast(Max(TransactionNumber) as integer),0) + 1,5)                 
       from JournalTransactions                 
                where journalcode = 'IP' + right(convert(varchar(8),getdate(),112),6)                 
                                     
                insert into JournalTransactions (                 
                    JournalCode, JournalType, TransactionNumber, TransactionDate, Description, IsPosted, DateCreated,                 
                    LastUpdateDateTime, CreatedBy, LastUpdateByUserID, IsVoid, VOidDate, RefferenceNumber, ApprovedDateTime, ApprovedByUserID                 
                )                 
             values (                 
                    @JournalCode, '02',@TransactionNumber, getdate(),'TRANS INV#:' + @InvoiceNo + '. GUARANTOR:' + @GuarantorName,1,                  
                    getdate(),getdate(),@UserID, @UserID, 0,                 
                    '',@InvoiceNo, getdate(),getdate()                 
                )                   
                                     
                insert into JournalTransactionDetails(                 
                    JournalID, ChartofaccountID, debit, credit, Description, SubledgerID, Documentnumber                 
                )                 
                select a.JournalID, b.Chartofaccountid,sum(b.Amount),0, a.Description, 0, @InvoiceNo                  
                from journaltransactions a                 
                left join #temp b                 
                    on 1 = 1                 
                where journalcode = @JournalCode                 
                    and transactionNumber = @TransactionNumber                 
                group by a.JournalID, a.Description, b.Chartofaccountid                 
                union all                   
                select a.JournalID, @COAPiutangDalamProses,0,  b.Amount, a.Description + '.' + 'Kwitansi:' + b.PaymentNo + '.Patient:' + b.PatientName,                 
                    0, @InvoiceNo                  
                from journaltransactions a                 
                left join #temp b                 
                    on 1 = 1                 
                where journalcode = @JournalCode                 
                    and transactionNumber = @TransactionNumber                 
            end                 
                                     
            select @Pesan = 'Approval Berhasil'                 
        end                 
                             
        commit                 
                                 
        select 'Succceed' as Status, @Pesan as Pesan                 
                                 
    end try                 
                             
    begin catch                
        rollback                 
                                 
        update a                 
        set a.isapproved = 0                 
        from invoices as a                 
        where invoiceno = @InvoiceNo                 
                select 'Failed' Status, Error_Message() as Pesan                 
    end catch                 
end                 
                         
if @Mode = 3                 
begin                 
    select journalid                 
    from journaltransactions                 
    where refferencenumber = @InvoiceNo                 
        and isposted = 1 and isvoid = 0                 
        and convert(varchar(6),transactiondate,112) < convert(varchar(6),getdate(),112)                 
        and 'ACC' != isnull((select usergroupID                 
                    from appuserusergroup a                 
                    where usergroupid = 'ACC'                 
                    and userid = @UserID),'')                 
end                 
                         
if @Mode = 4                 
begin                 
    begin try                 
        begin tran                 
                      
        -- update a    
        -- set a.isposted = 0, isvoid = 1, Lastupdatebyuserid = @UserID, LastUpdateDateTime = getdate()              
        -- from journaltransactions a              
        -- where refferencenumber = @InvoiceNo              
        --     and isposted = 1 and isvoid = 0              
          
        declare @TransactionNoBatal varchar(5), @NewJournalID int          
          
        SELECT @TransactionNoBatal = RIGHT(10000000 + ISNULL(MAX(CAST(TransactionNumber AS INTEGER)), 0) + 1, 5)          
        FROM JournalTransactions          
        WHERE LEFT(journalcode, 8) = 'RJ' + RIGHT(CONVERT(VARCHAR(8), GETDATE(), 112), 6);          
          
          
        select b.*, a.LastUpdateByUserID as userUpdate          
        into #JournalTransactionHeader          
        from invoices a          
        inner join JournalTransactions b          
            on b.RefferenceNumber = a.InvoiceNo          
            and b.IsVoid = 0          
        where InvoiceNo = @InvoiceNo          
          
        update a              
        set a.JournalCode = 'RJ' + right(convert(varchar(8),getdate(),112),6), a.TransactionNumber = @TransactionNoBatal,          
            a.[Description] = 'REVERSAL JOURNAL : ' + a.JournalCode + '-' + a.TransactionNumber + ' - ' + a.[Description],          
            a.LastUpdateByUserID = userUpdate, a.LastUpdateDateTime = getdate(), a.ApprovedDateTime = getdate(),          
            a.ApprovedByUserID = userUpdate, a.DateCreated = getdate(), a.CreatedBy = userUpdate,           
            a.RefferenceNumber = a.JournalCode + '-' + a.TransactionNumber          
        from #JournalTransactionHeader a          
          
        select a.*          
        into #tempDetail          
        from JournalTransactionDetails A          
        inner join #JournalTransactionHeader B          
            on b.JournalId = a.JournalId          
          
        update a          
        set a.debit = credit, a.credit = debit, DocumentNumber = '', [Description] = 'REVERSAL JOURNAL : ' + [Description]          
        from #tempDetail a          
          
        Insert into JournalTransactions(          
            [JournalCode], [JournalType], [TransactionNumber], [TransactionDate], [Description], [IsPosted], [DateCreated], [LastUpdateDateTime], [CreatedBy], [LastUpdateByUserID],           
            [IsVoid], [VoidDate], [RefferenceNumber], [ApprovedDateTime], [ApprovedByUserID]          
        )          
        select [JournalCode], [JournalType], [TransactionNumber], getdate(), [Description],           
            0, [DateCreated], [LastUpdateDateTime], [CreatedBy], [LastUpdateByUserID], [IsVoid], [VoidDate],           
            [RefferenceNumber], [ApprovedDateTime], [ApprovedByUserID]          
        from #JournalTransactionHeader          
          
        select @NewJournalID = journalID          
        from JournalTransactions          
        where journalcode = 'RJ' + right(convert(varchar(8),getdate(),112),6)          
            and TransactionNumber = @TransactionNoBatal          
          
        insert into JournalTransactionDetails(          
            [JournalId], [ChartOfAccountId], [Debit], [Credit], [Description], [SubLedgerId], [DocumentNumber]          
        )          
        select @NewJournalID, [ChartOfAccountId], [Debit], [Credit], b.[Description], [SubLedgerId], [DocumentNumber]          
        from #tempDetail a          
        left join #JournalTransactionHeader b          
            on b.JournalId = a.JournalId          
          
        commit              
                      
        select 'Succeed' as Status               
          
    end try                 
                             
    begin catch       
		rollback  
        select 'Failed' Status, Error_Message() as Pesan                 
    end catch                 
end                 
                         
if @Mode = 5              
begin             
    declare @healthcareID varchar(3), @totalinvoice numeric(10,0)                 
                         
    select @healthcareID = parametervalue                  
    from AppParameter               
    where parameterID = 'HealthcareID'                 
                         
    select a.InvoiceNo as [NO TAGIHAN],                  
        '''' + right(100 + day(b.InvoiceDate),2) + '/' + right(100 + month(b.InvoiceDate),2) + '/' + cast(year(b.InvoiceDate) as varchar) as [TGL TAGIHAN],                 
        '''' + right(100 + day(b.InvoiceDate),2) + '/' + right(100 + month(b.InvoiceDate),2) + '/' + cast(year(b.InvoiceDate) as varchar) as [TGL PEMIUTANGAN], c.RegistrationNo as [NO REGISTER],                 
        '''' + right(100 + day(d.RegistrationDate),2) + '/' + right(100 + month(d.RegistrationDate),2) + '/' + cast(year(d.RegistrationDate) as varchar) as [TGL MASUK],         
        '''' + right(100 + day(c.PaymentDate),2) + '/' + right(100 + month(c.PaymentDate),2) + '/' + cast(year(c.PaymentDate) as varchar)  as [TGL PULANG],                 
        e.MedicalNo as [NO RM], '''' + d.InsuranceID as [NIKES],                  
        replace(replace(e.FirstName,',',' ') + ' ' + replace(e.LastName,',',' '),'''','`') as [NAMA PASIEN],                 
        d.NoRujukan as [NO RUJUKAN], f.ClassName as [KELAS],                 
    replace(g.ParamedicName,',','.') as [DPJP UTAMA],                 
        stuff(                 
        (                 
            Select  ST1.ICD10 + ';' AS [text()]                 
            From bi.dbo. BIBillingGuarantor ST1                 
  inner join appparameter par                 
                on par.parameterID = 'healthcareID'                 
                and par.parametervalue = st1.healthcareID                 
            Where ST1.RegistrationNo = a.RegistrationNo                 
            ORDER BY ST1.ICD10           
            For XML PATH (''), TYPE                 
        ).value('.', 'VARCHAR(500)'), 6, 0, '') [DIAGNOSA],                  
                                 
        --h.ICD10 as [DIAGNOSA],                 
        case when SRRegistrationType = 'IPR'then 'RI' else 'RJ' end as [DEPARTEMEN]                 
    into #tempDetail1                 
    from invoicesItem  a                 
    left join invoices b                 
        on b.invoiceno = a.InvoiceNo                 
    LEFT join TransPayment c                 
        on c.PaymentNo = a.PaymentNo                 
    left join registration d                 
        on d.RegistrationNo = c.RegistrationNo                 
    left join vw_PatientCenter e                 
        on e.PatientID = d.PatientID                 
    left join Class f                 
        on f.ClassID = d.ClassID                 
    left join paramedic g                 
        on g.ParamedicID = d.ParamedicID                 
    --left join bi.dbo. BIBillingGuarantor h                 
    -- on h.healthcareID = '002'                 
    -- and h.RegistrationNo = d.RegistrationNo                 
    where a.invoiceno = @InvoiceNo--'AR-KDY/2024/06/05/0062'                 
                         
    select                  
        [NO TAGIHAN], [TGL TAGIHAN],                  
        [TGL PEMIUTANGAN], [NO REGISTER],                 
        [TGL MASUK],[TGL PULANG],                 
        [NO RM], [NIKES],                  
        [NAMA PASIEN],                
        [NO RUJUKAN], [KELAS],                 
        [DPJP UTAMA], [DIAGNOSA],                 
        '''' + right(100 + day(j.transactionDate),2) + '/' + right(100 + month(j.transactionDate),2) + '/' + cast(year(j.transactionDate) as varchar) as [TGL TRANSAKSI],                 
        [DEPARTEMEN],                 
        k.ServiceUnitName as [UNIT PELAYANAN TRANSAKSI],p.ItemName as [GROUP TRANSAKSI],                  
        j.itemid as [KODE TRANSAKSI],  replace(l.ItemName,',',' ') as [NAMA TRANSAKSI],                 
        cast(J.ChargeQuantity as integer) AS [JUMLAH], '' AS [SATUAN], replace(o.ParamedicName,',' , '.') as [NAMA DOKTER],                 
        cast((m.GuarantorAmount + m.PatientAmount) / j.chargeQuantity as numeric(10,0)) as [HARGA SATUAN YAKES],                  
        cast(m.PatientAmount as numeric(10,0)) as [TANGGUNGAN PASIEN], cast(m.GuarantorAmount as numeric(10,0)) as [TANGGUNGAN YAKES], 0  as [TANGGUNGAN BPJS]                 
    into #total                 
    from #tempDetail1 a               
    left join vwPaymentMergeBilling i                 
        on i.PaymentRegistrationNo = a.[NO REGISTER]                 
    left join vwRegistrationTransaction j                 
        on j.RegistrationNo = i.RegistrationNo                 
    left join serviceunit k                 
     on k.ServiceUnitID = j.ServiceUnitId                 
    left join item l                 
        on l.ItemID = j.ItemID                 
    inner join CostCalculation m                 
        on m.TransactionNo = j.TransactionNo                 
        and m.SequenceNo = j.SequenceNo                 
    left join TransChargesItemComp n                 
        on n.TariffComponentID = '04'                 
        and n.TransactionNo = j.TransactionNo                 
        and n.SequenceNo = j.SequenceNo                 
    left join paramedic o                 
        on o.ParamedicID = n.ParamedicID             
    left join AppStandardReferenceItem p                 
        on p.StandardReferenceID = 'billinggroup'                 
        and p.ItemID = l.SRBillingGroup                 
    union all                 
    select                  
        [NO TAGIHAN], [TGL TAGIHAN],                  
        [TGL PEMIUTANGAN], [NO REGISTER],                 
        [TGL MASUK],[TGL PULANG],                 
        [NO RM], [NIKES],                  
        [NAMA PASIEN],                 
        [NO RUJUKAN], [KELAS],                 
        [DPJP UTAMA], [DIAGNOSA],                 
        '''' + right(100 + day(j.PrescriptionDate),2) + '/' + right(100 + month(j.PrescriptionDate),2) + '/' + cast(year(j.PrescriptionDate) as varchar) as [TGL TRANSAKSI],                 
        [DEPARTEMEN],                 
        'PHARMACY' as [UNIT PELAYANAN TRANSAKSI],                 
        case when n.IsVitamin = 1 then 'VITAMIN'                 
            when n.IsNarcotic = 1 then 'NARCOTIC'                 
            when n.IsAntibiotic = 1 then 'ANTIBIOTIC'                 
            when n.IsPsychotropic = 1 then 'PSYCHOTROPIC'                 
            else o.ItemGroupName                  
        end as [GROUP TRANSAKSI],                  
        jj.itemid as [KODE TRANSAKSI],  l.ItemName as [NAMA TRANSAKSI],                 
        Jj.ResultQty AS [JUMLAH], n.SRItemUnit AS [SATUAN], [DPJP UTAMA],                 
        cast((m.GuarantorAmount + m.PatientAmount) / jj.ResultQty as numeric(10,0)) as [HARGA SATUAN YAKES],                  
        cast(m.PatientAmount as numeric(10,0)) as [TANGGUNGAN PASIEN], cast(m.GuarantorAmount as numeric(10,0)) as [TANGGUNGAN YAKES], 0  as [TANGGUNGAN BPJS]                 
    from #tempDetail1 a                 
    left join vwPaymentMergeBilling i                 
        on i.PaymentRegistrationNo = a.[NO REGISTER]                 
    left join TransPrescription j                 
        on j.RegistrationNo = i.RegistrationNo                 
        and j.IsApproval = 1                 
        and j.IsVoid = 0                 
        and j.ReferenceNo = ''                 
    left join TransPrescription jb                 
        on jb.ReferenceNo = j.PrescriptionNo                 
        and jb.IsApproval = 1                 
        and jb.IsVoid = 0                 
        and jb.IsPrescriptionReturn = 1                 
    Left join TransPrescriptionItem jj                  
        on jj.PrescriptionNo = j.PrescriptionNo                 
    left join item l                 
        on l.ItemID = jj.ItemID                 
    left join CostCalculation m                 
        on m.TransactionNo = jj.PrescriptionNo                
        and m.SequenceNo = jj.SequenceNo                 
    left join ItemProductMedic n                 
        on n.ItemID = l.ItemID                 
    left join itemgroup o                  
        on o.ItemGroupID = l.ItemGroupID                 
    where jb.PrescriptionNo is null                 
    and jj.PrescriptionNo is not null                 
    and jj.resultqty > 0                 
    order by a.[NO REGISTER], [KODE TRANSAKSI]                 
                         
    select [NO RM],[NO REGISTER], sum([TANGGUNGAN YAKES])   as totalyakes              
    into #rekapYakes              
    from #total                 
    group by [NO RM] ,[NO REGISTER]             
                         
    update a                  
    set a.[TANGGUNGAN YAKES] = totalyakes, a.DIAGNOSA = left(a.diagnosa,len(a.diagnosa)-1)                 
    from #total a                 
    inner join #rekapYakes b              
        on b.[NO RM] = a.[NO RM]              
        and b.[NO REGISTER] = a.[NO REGISTER]             
                         
    select  *                 
    from #total a                 
    order by a.[NO REGISTER], [KODE TRANSAKSI]                 
end              
             
if @Mode = 6 -- send ebill bni             
BEGIN             
    select a.InvoiceNo, b.GuarantorName, b.FinanceEmail, b.MobilePhoneNo,             
        d.NoVirtualAccount, sum(e.Amount) as Amount,              
        CONVERT(varchar(10), DATEADD(YEAR, 10, GETDATE()), 120) + 'T' +             
        CONVERT(varchar(8),  DATEADD(YEAR, 10, GETDATE()), 108) + '+07:00' as ExpiredDate,             
        a.GuarantorID             
    from invoices a             
    left join guarantor b             
        on b.GuarantorID = a.GuarantorID             
    left join AppParameter c             
        on c.ParameterID = 'healthcareID'             
    left join BridgeGuarantorVirtualAccountNew  d             
        on d.GuarantorID = a.GuarantorID             
        and d.HealthcareID = c.ParameterValue             
    left join InvoicesItem e             
        on e.InvoiceNo = a.InvoiceNo             
    where a.invoiceno = @InvoiceNo             
    group by a.InvoiceNo, b.GuarantorName, b.FinanceEmail, b.MobilePhoneNo,             
        d.NoVirtualAccount,a.GuarantorID             
end           
           
if @Mode = 7 -- send ebill bni           
BEGIN           
 select '' as InvoiceNo, b.GuarantorName, 'sasa@jec.co.id' as FinanceEmail, b.MobilePhoneNo,           
        d.NoVirtualAccount, 0 as Amount,            
        CONVERT(varchar(10), DATEADD(YEAR, 10, GETDATE()), 120) + 'T' +           
        CONVERT(varchar(8),  DATEADD(YEAR, 10, GETDATE()), 108) + '+07:00' as ExpiredDate,           
        d.GuarantorID, d.HealthcareID           
    from BridgeGuarantorVirtualAccountNew  d           
    left join guarantor b           
        on b.guarantorID = d.GuarantorID       where NoVirtualAccount = @NoVirtualAccount           
end           
           
if @Mode = 8           
begin            
    insert into APIResponseLog           
    select 'VABNI', @GuarantorID, @Response, @ResponseMessage, getdate()           
           
    update a           
    set a.isSent = 1           
    from BridgeGuarantorVirtualAccountNew a           
    where guarantorID = @GuarantorID           
    and NoVirtualAccount = @NoVirtualAccount           
end           
           
if @Mode = 9          
begin            
    select NoVirtualAccount           
    from BridgeGuarantorVirtualAccountNew          
    where isnull(isSent,0) = 0           
    and bankID = 21          
           
end         
        
if @Mode = 10       
BEGIN        
   select distinct b.*        
     INTO #Registration        
     from InvoicesItem a        
     left join Registration b        
         on b.RegistrationNo = a.RegistrationNo        
     where invoiceNo = @InvoiceNo;        
        
    WITH ActiveNormalTariff AS (        
        SELECT         
            ItemID,        
            Price AS NormalPrice,        
            StartingDate,        
 -- Mengurutkan dari yang paling dekat dengan tanggal transaksi ke belakang        
            ROW_NUMBER() OVER (PARTITION BY ItemID ORDER BY StartingDate DESC) as rn        
        FROM itemtariff        
    )        
    -- Langkah 2: Gabungkan dan filter yang harganya 30% lebih mahal        
    SELECT         
        a.RegistrationNo,        
        a.ItemID        
    into [#Emergency]        
    FROM vwregistrationtransaction a        
    INNER JOIN #Registration b        
        ON b.RegistrationNo = a.RegistrationNo        
    where isnull(a.isemergency,0) = 1     
        and a.itemid <> 'ADM-0003';        
        
    WITH RankedDiagnose AS (        
        SELECT         
            a.RegistrationNO, -- GANTI dengan nama kolom nomor registrasi Anda (misal: RegistrationNo)        
            a.icd10 AS DiagnoseCode,        
            b.DiagnoseName,        
            ROW_NUMBER() OVER (        
                PARTITION BY a.RegistrationNO -- GANTI dengan nama kolom nomor registrasi Anda        
                ORDER BY a.icd10 -- Mengurutkan diagnosa, bisa diganti berdasarkan kriteria lain        
            ) AS RowNum        
        FROM BIBillingGuarantor a        
        LEFT JOIN Diagnose b        
            ON b.DiagnoseID = a.icd10        
        left join GuarantorTariffLama c        
            on c.GuarantorID = a.GuarantorID        
        inner join AppParameter d        
            on d.ParameterID = 'healthcareID'        
            and d.ParameterValue = a.HealthcareID        
        WHERE c.GuarantorID is null        
    )        
    SELECT         
        RegistrationNO, -- GANTI dengan nama kolom nomor registrasi Anda        
                
        -- Diagnosa 1        
        MAX(CASE WHEN RowNum = 1 THEN DiagnoseCode END) AS [ICD X DIAGNOSIS PRIMARY],        
        MAX(CASE WHEN RowNum = 1 THEN DiagnoseName END) AS [ICD X DESC PRIMARY],        
                
        -- Diagnosa 2        
        MAX(CASE WHEN RowNum = 2 THEN DiagnoseCode END) AS [ICD X DIAGNOSIS SECONDARY],        
        MAX(CASE WHEN RowNum = 2 THEN DiagnoseName END) AS [ICD X DESC SECONDARY]        
    into #Diagnose        
    FROM RankedDiagnose        
    GROUP BY RegistrationNO; -- GANTI dengan nama kolom nomor registrasi Anda        
        
    declare @ProvID varchar(50), @ProvName varchar(100)  
  
    select @ProvID = a.itemName, @ProvName = a.Note  
    from AppStandardReferenceItem  a  
    inner join AppParameter b  
        on b.ParameterID = 'HealthcareID'  
        and b.ParameterValue = a.itemid  
    where StandardReferenceID = 'ProviderIDAlianz'  
  
    select @ProvID as PROVID,@ProvName as PROVIDER_NAME,        
        case when cc.ItemGroupID is not null then 'ALKES'         
            when std.ItemID is not null then 'IOL'         
            when c.ItemID = 'ADM-0003' then 'ADMRAWAT'        
        else         
            b.ItemID + case when bb.TariffComponentID is not null then '-' + bb.TariffComponentID else '' end +      
            case when n.TypeID is not null then '-' + n.TypeName else '' end      
        END  as SERVICECODE,        
        LTRIM(RTRIM(c.ItemName)) + case when bb.TariffComponentID is not null then ' - ' +         
            case when bb.tariffComponentID = '01' then 'BIAYA RS'        
                WHEN Bb.TariffComponentID = '02' THEN 'DOKTER PENDUKUNG'        
                when bb.TariffComponentID = '03' then 'DOKTER ANESTESI'        
                when bb.TariffComponentID = '04' then 'DOKTER DPJP'        
          end +  
            case when n.TypeID is not null then '-' + n.TypeName else '' end  
        else '' end as 'SERVICECODE DESCRIPTION',        
        a.ClassID as 'SERVICECODE KELAS', KELAS,        
        case when e.ChartOfAccountCode in('4.01.01.01.01','4.01.01.01.02') then  'SURGERY' ELSE 'NON SURGERY' END as 'RUANG BEDAH (SURGERY)/NON RUANG BEDAH (NON SURGERY)',        
        case when emg.RegistrationNo is not null then 'CITO'         
        else ''        
      end as HELPER,        
        (isnull(bb.price,b.Price) / case when emg.RegistrationNo is not null then 1.30 else 1 end) - isnull(bb.DiscountAmount, b.DiscountAmount)  as Tariff,        
        '' as TariffDescription,        
        b.ChargeQuantity as Quantity,        
        ((isnull(bb.price,b.Price)) - isnull(bb.DiscountAmount,b.DiscountAmount / b.ChargeQuantity)) * b.ChargeQuantity as 'TOTAL BILLED',        
        FORMAT(B.transactionDate,'MM/dd/yyyy HH:MM') AS 'GIVEN DATE (MONTH, DAY, YEAR)',        
        '' as 'HEAMODIALISA/CHEMOTHERAPY/ODC/PHYSIOTHERAPY/RADIOTHERAPY',        
        '' as 'HEAMODIALISA/CHEMOTHERAPY/ODC/PHYSIOTHERAPY/RADIOTHERAPY DESCRIPTION',        
        j.[ICD X DIAGNOSIS PRIMARY] as 'ICD X DIAGNOSIS PRIMARY',        
        j.[ICD X DESC PRIMARY] as 'ICD X DESC PRIMARY',        
        j.[ICD X DIAGNOSIS SECONDARY] as 'ICD X DIAGNOSIS SECONDARY',        
        j.[ICD X DESC SECONDARY] as 'ICD X DESC SECONDARY',        
        case when bb.TariffComponentID is null then h.ParamedicName else g.ParamedicName END as 'PHYSICIAN NAME',        
        case when TariffComponentID = '04' then 'DPJP' else 'POLICLINIC' end as 'PHYSICIAN DESCRIPTION (DPJP/IGD/POLICLINIC)',        
        i.FirstName + ' ' + i.MiddleName + ' ' + i.LastName as 'CLIENT NAME',        
        format(i.DateOfBirth,'MM/dd/yy') as 'CLIENTS DOB (month, day, year)',        
        i.Sex as 'CLIENTS SEX',        
        i.StreetName + ' ' + i.District + ' ' + i.County + ' ' + i.City as 'CLIENTS ADDRESS',        
        a.InsuranceID as 'CLIENTS MEMBER ID',        
        i.MedicalNo as 'CLIENTS MR NUMBER',        
        'xxx00001' as 'CLIENTS INVOICE NUMBER',        
        a.RegistrationNo as 'CLIENTS REGISTER NUMBER',        
        '' as 'CLIENTS OTHER NUMBER',        
        format(a.RegistrationDate,'MM/dd/yyyy') as 'ADMISSION',        
        format(o.PaymentDate,'MM/dd/yyyy')  as 'DISCHARGE',        
        datediff(day,cast(a.RegistrationDate as date),cast(o.PaymentDate as date)) as 'LOS'        
    from #registration a        
    left join vwRegistrationTransaction b        
        on b.RegistrationNo = a.RegistrationNo        
    left join TransChargesItemComp bb        
        on bb.TransactionNo = b.TransactionNo        
        and bb.SequenceNo = b.SequenceNo        
    left join item c        
        on c.ItemID = b.ItemID        
    left join itemgroup cc        
        ON cc.ItemGroupID = c.ItemGroupID        
        and itemgroupname like '%alkes%'        
    left join AppStandardReferenceItem std        
        on std.StandardReferenceID = 'ItemGroupIOL'        
        and std.ItemID = c.ItemGroupID        
    left join ServiceUnitItemService d        
        on d.ServiceUnitID = b.ResponUnitID        
        and d.ItemID = b.ItemID        
    left join chartofaccounts e        
        on e.ChartOfAccountId = d.ChartOfAccountId        
    LEFT JOIN(        
        SELECT 'C00' AS SERVICECODE_KELAS, 'VVIP' AS KELAS UNION ALL        
        SELECT 'C001' AS SERVICECODE_KELAS, 'VIP' UNION ALL        
        SELECT 'C002' AS SERVICECODE_KELAS, 'KELAS I' UNION ALL        
        SELECT 'C003' AS SERVICECODE_KELAS, 'KELAS II' UNION ALL        
        SELECT 'C004' AS SERVICECODE_KELAS, 'KELAS III' UNION ALL        
        SELECT 'C005' AS SERVICECODE_KELAS, 'NON KELAS'         
    ) Dd        
        ON SERVICECODE_KELAS = a.ClassID               
    left join paramedic g        
        on g.ParamedicID = bb.ParamedicID        
    left join paramedic h        
        on h.ParamedicID = a.ParamedicID        
    left join vw_PatientCenter i        
        on i.PatientID = a.PatientID        
    left join #Diagnose j        
        on j.RegistrationNo = a.RegistrationNo        
        and j.[ICD X DESC PRIMARY] is not null        
    left join ItemProductMedic jj        
 on jj.ItemID = c.ItemID        
    left join #Emergency emg        
        on emg.RegistrationNo = a.RegistrationNo        
        and emg.ItemID = b.ItemID        
    left join CostCalculation m                 
        on m.TransactionNo = b.TransactionNo                
        and m.SequenceNo = b.SequenceNo                 
    left join MasterTypeAdditionalTariff n      
        on n.TypeID = b.TypeID      
    left join transpayment o      
        on o.RegistrationNo = a.RegistrationNo 
    where c.SRItemType not in('21','11')        
        and c.itemname not like '%delico - %'        
        and c.itemname not like '%mm juice - %'        
        --and m.GuarantorAmount > 0        
        -- and year(a.RegistrationDate) = 2026        
        
    UNION ALL        
    select 'OJAKCE-000' as PROVID,'RS JAKARTA EYE CENTER MENTENG' as PROVIDER_NAME,        
        case when c.SRItemType = '11' then 'OBAT'         
            when cc.ItemGroupID is not null then 'ALKES'         
        end as SERVICECODE,        
        LTRIM(RTRIM(c.ItemName))  as 'SERVICECODE DESCRIPTION',        
        a.ClassID as 'SERVICECODE KELAS', KELAS,        
        'NON SURGERY' as 'RUANG BEDAH (SURGERY)/NON RUANG BEDAH (NON SURGERY)',        
        '' as HELPER,        
        bb.price - bb.DiscountAmount as Tariff,        
        '' as TariffDescription,        
        bb.TakenQty as Quantity,        
        (bb.price - bb.DiscountAmount) * bb.TakenQty as 'TOTAL BILLED',        
        FORMAT(B.PrescriptionDate,'MM/dd/yy HH:MM') AS 'GIVEN DATE (MONTH, DAY, YEAR)',        
        '' as 'HEAMODIALISA/CHEMOTHERAPY/ODC/PHYSIOTHERAPY/RADIOTHERAPY',        
        '' as 'HEAMODIALISA/CHEMOTHERAPY/ODC/PHYSIOTHERAPY/RADIOTHERAPY DESCRIPTION',        
        j.[ICD X DIAGNOSIS PRIMARY] as 'ICD X DIAGNOSIS PRIMARY',        
        j.[ICD X DESC PRIMARY] as 'ICD X DESC PRIMARY',        
        j.[ICD X DIAGNOSIS SECONDARY] as 'ICD X DIAGNOSIS SECONDARY',        
        j.[ICD X DESC SECONDARY] as 'ICD X DESC SECONDARY',        
        g.ParamedicName as 'PHYSICIAN NAME',        
        'POLICLINIC' as 'PHYSICIAN DESCRIPTION (DPJP/IGD/POLICLINIC)',        
        i.FirstName + ' ' + i.MiddleName + ' ' + i.LastName as 'CLIENT NAME',        
        format(i.DateOfBirth,'MM/dd/yy') as 'CLIENTS DOB (month, day, year)',        
        i.Sex as 'CLIENTS SEX',        
        i.StreetName + ' ' + i.District + ' ' + i.County + ' ' + i.City as 'CLIENTS ADDRESS',        
        a.InsuranceID as 'CLIENTS MEMBER ID',        
        i.MedicalNo as 'CLIENTS MR NUMBER',        
        'xxxxx00002' as 'CLIENTS INVOICE NUMBER',        
        a.RegistrationNo as 'CLIENTS REGISTER NUMBER',        
        '' as 'CLIENTS OTHER NUMBER',        
        format(a.RegistrationDate,'MM/dd/yy') as 'ADMISSION',        
        format(o.PaymentDate,'MM/dd/yy')  as 'DISCHARGE',        
        datediff(day,cast(a.RegistrationDate as date),cast(o.PaymentDate as date)) as 'LOS'        
    from #registration a        
    inner join vwTransPrescription b        
        on b.RegistrationNo = a.RegistrationNo        
    left join TransPrescriptionItem bb        
        on bb.PrescriptionNo = b.PrescriptionNo        
    left join item c        
        on c.ItemID = bb.ItemID        
    left join itemgroup cc        
        ON cc.ItemGroupID = c.ItemGroupID        
        and itemgroupname like '%alkes%'        
    LEFT JOIN(        
        SELECT 'C00' AS SERVICECODE_KELAS, 'VVIP' AS KELAS UNION ALL        
        SELECT 'C001' AS SERVICECODE_KELAS, 'VIP' UNION ALL        
        SELECT 'C002' AS SERVICECODE_KELAS, 'KELAS I' UNION ALL        
        SELECT 'C003' AS SERVICECODE_KELAS, 'KELAS II' UNION ALL        
        SELECT 'C004' AS SERVICECODE_KELAS, 'KELAS III' UNION ALL        
        SELECT 'C005' AS SERVICECODE_KELAS, 'NON KELAS'         
    ) Dd        
        ON SERVICECODE_KELAS = a.ClassID               
    left join paramedic g        
        on g.ParamedicID = a.ParamedicID        
    left join paramedic h        
        on h.ParamedicID = a.ParamedicID        
    left join vw_PatientCenter i        
        on i.PatientID = a.PatientID        
    left join #Diagnose j        
        on j.RegistrationNo = a.RegistrationNo        
         and j.[ICD X DESC PRIMARY] is not null        
    left join ItemProductMedic jj        
        on jj.ItemID = c.ItemID        
    left join CostCalculation m                 
        on m.TransactionNo = b.PrescriptionNo               
        and m.SequenceNo = bb.SequenceNo                
    left join transpayment o      
        on o.RegistrationNo = a.RegistrationNo  
    where c.itemname not like '%delico - %'        
        and c.itemname not like '%mm juice - %'        
        -- and year(a.RegistrationDate) = 2026        
        --and m.GuarantorAmount > 0        
    order by 'CLIENTS REGISTER NUMBER', SERVICECODE        
        
    drop table  #Diagnose         
    drop table #Registration         
    drop table #Emergency        
end    
  
 
if @Mode = 11 --validasi direct void , add by ricky 20261006 
BEGIN   
 
	select pesan = 'Invoice '+ InvoiceNo +' statusnya sudah Void, silahkan refresh halaman ini.'  
	from invoices   
	where invoiceno =  @InvoiceNo 
		and isvoid = 1 
 
end