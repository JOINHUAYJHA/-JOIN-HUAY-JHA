require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const cron = require('node-cron'); 
const http = require('http');
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { 
  cors: { origin: "*", methods: ["GET", "POST", "PUT", "DELETE"] } 
});

app.use(cors());
// สร้างเส้นทางสำหรับปลุกเซิร์ฟเวอร์
app.get('/keep-awake', (req, res) => {
  res.status(200).send('I am awake!');
});
app.use(express.json({ limit: '50mb' }));

// ==========================================
// 🔌 เชื่อมต่อ MongoDB
// ==========================================
mongoose.connect(process.env.MONGODB_URI)
  .then(() => console.log('✅ เชื่อมต่อ MongoDB สำเร็จ'))
  .catch(err => console.error('❌ เชื่อมต่อ MongoDB ล้มเหลว:', err));

// ==========================================
// 📢 ระบบส่งแจ้งเตือน Telegram
// ==========================================
const sendTelegramNotify = async (message) => {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  
  if (!token || !chatId) return; 
  try {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: message, parse_mode: 'HTML' })
    });
    if (!response.ok) {
      const errorText = await response.text();
      console.error(`❌ Telegram API Error: ${response.status} - ${errorText}`);
    }
  } catch (error) { 
    console.error('❌ ส่ง Telegram ไม่สำเร็จ:', error.message); 
  }
};

// ==========================================
// 🔐 ระบบยืนยันตัวตนพื้นฐาน (Token)
// ==========================================
const checkAuth = (req, res, next) => {
  const pin = req.headers['authorization'];
  if (pin === process.env.ADMIN_PIN) {
    next();
  } else {
    const deviceInfo = req.body.deviceInfo || req.query.deviceInfo || "ไม่ทราบอุปกรณ์";
    const location = req.body.location || req.query.location || "ไม่ทราบพิกัด";
    const methodType = req.method === 'GET' ? '(GET)' : '(POST/PUT/DELETE)';
    
    sendTelegramNotify(`⚠️ <b>แจ้งเตือนความปลอดภัย!</b>\n❌ มีความพยายามเข้าถึงข้อมูลแต่ <b>ใส่ PIN ผิด</b> ${methodType}\n📱 อุปกรณ์: ${deviceInfo}\n📍 พิกัด: ${location}`);
    res.status(403).json({ status: 'error', message: 'Unauthorized: ปฏิเสธการเข้าถึง' });
  }
};

// ==========================================
// 📦 โครงสร้างฐานข้อมูล
// ==========================================
const itemSchema = new mongoose.Schema({ category: String, type: String, number: String, price: Number, memo: String, realTimestamp: Number });
const billSchema = new mongoose.Schema({
  billId: { type: String, required: true, unique: true },
  customerName: { type: String, default: 'ลูกค้าทั่วไป' },
  totalAmount: { type: Number, required: true },
  discountPercent: { type: Number, default: 0 }, 
  discountAmount: { type: Number, default: 0 },
  netAmount: { type: Number, default: 0 },
  items: [itemSchema],
  createdAt: { type: Date, default: Date.now }
});
const appDataSchema = new mongoose.Schema({ key: { type: String, required: true, unique: true }, value: { type: mongoose.Schema.Types.Mixed, required: true } });
const auditLogSchema = new mongoose.Schema({ action: { type: String, required: true }, billId: { type: String, required: true }, details: { type: String }, deviceInfo: { type: String }, location: { type: String }, timestamp: { type: Date, default: Date.now } });

const Bill = mongoose.model('Bill', billSchema);
const ArchiveBill = mongoose.model('ArchiveBill', billSchema); 
const AppData = mongoose.model('AppData', appDataSchema);
const AuditLog = mongoose.model('AuditLog', auditLogSchema); 

// ==========================================
// 🔐 API ยืนยันตัวตน (Login)
// ==========================================
app.post('/api/verify_pin', async (req, res) => {
  const { pin, deviceInfo = "ไม่ทราบอุปกรณ์", location = "ไม่ทราบพิกัด" } = req.body;
  const loginTime = new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });

  if (pin === process.env.ADMIN_PIN) {
    sendTelegramNotify(`✅ <b>เข้าสู่ระบบสำเร็จ!</b>\n⏰ เวลา: ${loginTime}\n📱 อุปกรณ์: ${deviceInfo}\n📍 พิกัด: ${location}`);
    res.json({ status: 'success', message: 'เข้าสู่ระบบสมบูรณ์' });
  } else {
    sendTelegramNotify(`⚠️ <b>แจ้งเตือนความปลอดภัย!</b>\n❌ มีคนพยายามล็อกอินแต่ <b>ใส่ PIN ผิด</b>\n⏰ เวลา: ${loginTime}\n📱 อุปกรณ์: ${deviceInfo}\n📍 พิกัด: ${location}`);
    res.status(401).json({ status: 'error', message: 'รหัส PIN ไม่ถูกต้อง' });
  }
});

// ==========================================
// 🚀 API ROUTES (ระบบจัดการบิล)
// ==========================================
app.get('/api/appdata', checkAuth, async (req, res) => {
    try {
        const allData = await AppData.find();
        const dataObj = {};
        allData.forEach(item => { dataObj[item.key] = item.value; });
        res.json({ status: 'success', data: dataObj });
    } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.post('/api/appdata', checkAuth, async (req, res) => {
    try {
        const { key, value } = req.body;
        if (!key) return res.status(400).json({ status: 'error', message: 'กรุณาระบุชื่อคีย์' });
        await AppData.findOneAndUpdate({ key: key }, { value: value }, { upsert: true, new: true });
        
        io.emit('data_updated', { message: `อัปเดตข้อมูล ${key} แบบ Real-time 🔄` });

        res.json({ status: 'success', message: 'ซิงค์ข้อมูลสำเร็จ' });
    } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.get('/api/bills', checkAuth, async (req, res) => {
  try {
    const bills = await Bill.find().sort({ createdAt: -1 });
    let flatData = [];
    bills.forEach(b => {
      b.items.forEach(i => {
        flatData.push({
          category: i.category, billId: b.billId, timestamp: b.createdAt,
          customer: b.customerName, type: i.type, number: i.number, price: i.price, memo: i.memo,
          realTimestamp: i.realTimestamp,
          discountAmount: b.discountAmount // 👈 ส่งส่วนลดกลับไปที่หน้าเว็บ
        });
      });
    });
    res.json({ status: 'success', data: flatData });
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.post('/api/bills', checkAuth, async (req, res) => {
  try {
    const { customerName, items, timestamp, deviceInfo = "ไม่ทราบอุปกรณ์", location = "ไม่ทราบพิกัด", discountPercent, discountAmount, netAmount } = req.body;
    
    if (!items || !Array.isArray(items)) {
      return res.status(400).json({ status: 'error', message: 'ข้อมูลรายการแทงไม่ถูกต้อง' });
    }

    const customerNameNew = customerName || "ลูกค้าทั่วไป";
    const d = timestamp ? new Date(timestamp) : new Date();
    const shortDate = String(d.getDate()).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0');
    
    const timeStr = Date.now().toString().slice(-3);
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const billIdNew = `B${shortDate}-${timeStr}${randomNum}`;

    let totalPrice = 0;
    let validItems = [];
    
    items.forEach(i => {
      let p = parseFloat(i.price);
      if (!isNaN(p) && p > 0) {
        totalPrice += p;
        validItems.push({ category: i.category || "ข้อมูลบิลทั่วไป", type: i.type, number: String(i.number).replace(/^'/, '').trim(), price: p, memo: i.memo || "-", realTimestamp: i.realTimestamp });        
      }
    });

    if (validItems.length === 0) throw new Error("ไม่มีรายการที่สามารถบันทึกได้");

    // บันทึกบิลพร้อมส่วนลด
    const newBill = new Bill({ 
      billId: billIdNew, 
      customerName: customerNameNew, 
      totalAmount: totalPrice, 
      discountPercent: discountPercent || 0,
      discountAmount: discountAmount || 0,
      netAmount: netAmount || totalPrice,
      items: validItems, 
      createdAt: d 
    });
    await newBill.save();

    let msg = `🧾 <b>โพยใหม่เข้าสู่ระบบ!</b>\n👤 ลูกค้า: ${customerNameNew}\n🏷️ รหัส: ${billIdNew} (${validItems.length} รายการ)\n💰 ยอดรวม: ${totalPrice.toLocaleString()} ฿\n🎁 ส่วนลด: ${(discountAmount || 0).toLocaleString()} ฿\n💵 ยอดสุทธิ: ${(netAmount || totalPrice).toLocaleString()} ฿\n`;
    sendTelegramNotify(msg);

    io.emit('data_updated', { message: `📥 มีโพยใหม่เข้า: ${customerNameNew} (${(netAmount || totalPrice).toLocaleString()} ฿)` });

    res.json({ status: 'success', billId: billIdNew, timestamp: d });
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.put('/api/bills/:billId', checkAuth, async (req, res) => {
  try {
    const targetBillId = req.params.billId;
    const { customerName, items, deviceInfo = "ไม่ทราบอุปกรณ์", location = "ไม่ทราบพิกัด" } = req.body;
    
    if (!items || !Array.isArray(items)) {
      return res.status(400).json({ status: 'error', message: 'ข้อมูลรายการแทงไม่ถูกต้อง' });
    }

    const cName = customerName || "ลูกค้าทั่วไป";

    let newTotal = 0; let validItems = [];
    items.forEach(i => {
      let p = parseFloat(i.price);
      if (!isNaN(p) && p > 0) {
        newTotal += p;
        validItems.push({ category: i.category || "ข้อมูลบิลทั่วไป", type: i.type, number: String(i.number).replace(/^'/, '').trim(), price: p, memo: i.memo || "-", realTimestamp: i.realTimestamp });        
      }
    });

    await Bill.findOneAndUpdate({ billId: targetBillId }, { customerName: cName, items: validItems, totalAmount: newTotal });
    await new AuditLog({ action: 'EDIT_BILL', billId: targetBillId, details: `ยอดใหม่: ${newTotal} ฿`, deviceInfo, location }).save();
    sendTelegramNotify(`✏️ <b>แจ้งเตือน: มีการแก้ไขบิล!</b>\n👤 ลูกค้า: ${cName}\n🏷️ รหัสบิล: ${targetBillId}\n💰 ยอดใหม่หลังแก้: ${newTotal.toLocaleString()} ฿`);

    io.emit('data_updated', { message: `✏️ บิล ${targetBillId} ถูกแก้ไขข้อมูล` });

    res.json({ status: 'success', message: 'แก้ไขสำเร็จ' });
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.delete('/api/bills/:billId', checkAuth, async (req, res) => {
  try {
    const targetBillId = req.params.billId;
    const deviceInfo = req.query.deviceInfo || req.body.deviceInfo || "ไม่ทราบอุปกรณ์";
    const location = req.query.location || req.body.location || "ไม่ทราบพิกัด";

    const bill = await Bill.findOneAndDelete({ billId: targetBillId });
    if (bill) {
      await new AuditLog({ action: 'DELETE_BILL', billId: targetBillId, details: `ลบ ${bill.totalAmount} ฿`, deviceInfo, location }).save();
      sendTelegramNotify(`🗑️ <b>แจ้งเตือน: มีการลบบิล!</b>\n🏷️ รหัสบิล: ${targetBillId}\n❌ ลบออกไป ${bill.items.length} รายการ`);
      io.emit('data_updated', { message: `🗑️ บิล ${targetBillId} ถูกลบออกจากระบบ` });
      res.json({ status: 'success', message: 'ลบสำเร็จ' });
    } else { res.status(404).json({ status: 'error', message: 'ไม่พบบิลที่ต้องการลบ' }); }
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.post('/api/archive', checkAuth, async (req, res) => {
  try {
    const bills = await Bill.find();
    if (bills.length > 0) {
      await ArchiveBill.insertMany(bills);
      await Bill.deleteMany({});
      sendTelegramNotify(`⚠️ ตัดรอบสำเร็จ โอนย้ายเข้าเก็บใน Archive เรียบร้อย`);
      io.emit('data_updated', { message: `📦 ระบบทำการตัดรอบงวดเรียบร้อยแล้ว` });
      res.json({ status: 'success', message: `ตัดรอบสำเร็จ` });
    } else { res.json({ status: 'error', message: 'ไม่มีข้อมูลบิลใหม่ให้ตัดรอบ' }); }
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.post('/api/migrate', checkAuth, async (req, res) => {
  try {
    const { googleSheetUrl } = req.body;
    if (!googleSheetUrl) throw new Error('ไม่ได้ระบุ URL');
    const response = await fetch(googleSheetUrl);
    const textData = await response.text();
    let result = JSON.parse(textData);
    let rawData = Array.isArray(result) ? result : (result.data || result.items || result.result || []);
    if (rawData.length === 0) throw new Error('ไม่พบรายการ');

    let groupedBills = {};
    rawData.forEach(item => {
      let bId = item.billId || item.id || 'B-OLD-' + Math.floor(1000 + Math.random() * 9000);
      if (!groupedBills[bId]) groupedBills[bId] = { billId: bId, customerName: item.customerName || item.customer || 'ลูกค้าทั่วไป', timestamp: item.timestamp || item.date || new Date(), totalAmount: 0, items: [] };
      let p = parseFloat(item.price || item.amount);
      if (!isNaN(p) && p > 0) {
        groupedBills[bId].totalAmount += p;
        groupedBills[bId].items.push({ category: item.category || 'ทั่วไป', type: item.type, number: String(item.number || item.num).replace(/^'/, '').trim(), price: p, memo: item.memo || '-' });
      }
    });

    let count = 0;
    for (let key in groupedBills) {
      const b = groupedBills[key];
      const exist = await Bill.findOne({ billId: b.billId });
      const existArchived = await ArchiveBill.findOne({ billId: b.billId });
      if (!exist && !existArchived) {
        await new Bill({ billId: b.billId, customerName: b.customerName, totalAmount: b.totalAmount, items: b.items, createdAt: b.timestamp }).save();
        count++;
      }
    }
    if (count > 0) {
        sendTelegramNotify(`🚚 นำเข้าบิลเก่าจำนวน ${count} บิล`);
        io.emit('data_updated', { message: `📥 ดึงประวัติเก่าสำเร็จ ${count} บิล` });
    }
    res.json({ status: 'success', message: `ดึงข้อมูลเสร็จสิ้น!` });
  } catch (error) { res.status(500).json({ status: 'error', message: error.message }); }
});

app.post('/api/notify', checkAuth, async (req, res) => {
  try {
    const { message } = req.body;
    if (message) {
      await sendTelegramNotify(message);
    }
    res.json({ status: 'success' });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// ==========================================
// 🔍 API สำหรับตรวจสอบบิล (Check Bill 4 ตัวท้ายสำหรับลูกค้า)
// ==========================================
app.get('/api/check-bill/:code', async (req, res) => {
  try {
    const { code } = req.params;
    
    const bill = await Bill.findOne({ billId: new RegExp(code + '$', 'i') });
    
    if (!bill) {
      return res.json({ status: 'not_found' });
    }

    const winnerRecord = await AppData.findOne({ key: 'winnersData' });
    let isWin = false;
    let totalWinAmount = 0;
    let winDetails = []; 
    let winPeriod = "";  

    if (winnerRecord && winnerRecord.value) {
        const winnersData = winnerRecord.value;
        for (let dateKey in winnersData) {
            let winnersList = winnersData[dateKey];
            if (Array.isArray(winnersList)) {
                winnersList.forEach(winItem => {
                    if (winItem.billId === bill.billId) {
                        isWin = true;
                        totalWinAmount += Number(winItem.payout || 0);
                        
                        let match = dateKey.match(/(.+?)\s*\((.+?)\)/);
                        if (match) {
                            winPeriod = `งวด ${match[2]} (${match[1]})`;
                        } else {
                            winPeriod = `งวด ${dateKey}`;
                        }

                        winDetails.push(`- ${winItem.type} [${winItem.number}]`);
                    }
                });
            }
        }
    }

    if (isWin) {
      res.json({ 
          status: 'win', 
          amount: totalWinAmount,
          period: winPeriod,         
          details: winDetails        
      });
    } else {
      res.json({ status: 'lose' });
    }
    
  } catch (error) {
    console.error("Check Bill Error:", error);
    res.status(500).json({ status: 'error', message: 'ระบบตรวจสอบขัดข้อง' });
  }
});

// ==========================================
// 🏆 API สำหรับหน้าเช็คผลรางวัลผ่าน QR Code (มีสถานะ รอผล/ถูก/ไม่ถูก)
// ==========================================
app.get('/api/check_result', async (req, res) => {
  try {
    const billId = req.query.id;
    if (!billId) {
      return res.json({ status: 'error', message: 'ไม่พบรหัสบิล' });
    }

    // 1. ค้นหาข้อมูลบิลใน MongoDB
    const targetBill = await Bill.findOne({ billId: billId });
    if (!targetBill) {
      return res.json({ status: 'error', message: 'ไม่พบข้อมูลบิลในระบบ' });
    }

    // 2. ดึงข้อมูลประวัติการประกาศผลรางวัลจาก AppData
    const winnerRecord = await AppData.findOne({ key: 'winnersData' });
    const winnersData = winnerRecord && winnerRecord.value ? winnerRecord.value : {};

    let hasBeenDrawn = false; // ตัวแปรเช็คว่าหวยงวดนี้ถูกประกาศผลหรือยัง
    let isWinner = false;     // ตัวแปรเช็คว่าบิลนี้ถูกรางวัลไหม
    let winDetails = [];
    let totalPayout = 0;

    // หาหมวดหมู่ของบิล (หวยไทย, หวยลาว ฯลฯ)
    const billCategory = targetBill.items.length > 0 ? targetBill.items[0].category : '';
    
    // แปลงวันที่ซื้อเป็นฟอร์แมต YYYY-MM-DD เพื่อเทียบกับวันที่ประกาศผล
    // จัดการ Timezone ให้ตรงกับเวลาไทย (เผื่อ Server อยู่ต่างประเทศ)
    const d = new Date(targetBill.createdAt);
    const localDate = new Date(d.getTime() + (7 * 60 * 60 * 1000)); 
    const billDateStr = localDate.toISOString().split('T')[0];

    // 3. วนลูปตรวจสอบประวัติการประกาศผล
    for (let dateKey in winnersData) {
      let winnersInDraw = winnersData[dateKey];
      
      // เช็คว่าเคยมีการประกาศผลในหมวดและวันที่เดียวกับบิลนี้ไหม
      // dateKey จะอยู่ในรูปแบบเช่น "หวยลาว (2026-11-05)"
      if (dateKey.includes(billCategory) && dateKey.includes(billDateStr)) {
        hasBeenDrawn = true; // ✔️ งวดนี้ประกาศผลแล้ว
      }

      // ถ้ามีคนถูกรางวัล ลองค้นหาดูว่ามีบิลนี้อยู่ในกลุ่มผู้โชคดีไหม
      if (winnersInDraw && Array.isArray(winnersInDraw)) {
        let thisBillWins = winnersInDraw.filter(w => w.billId === billId);
        if (thisBillWins.length > 0) {
          isWinner = true; // 🎉 บิลนี้ถูกรางวัล
          winDetails = thisBillWins;
          totalPayout = thisBillWins.reduce((sum, w) => sum + w.payout, 0);
          hasBeenDrawn = true; // ยืนยันอีกรอบว่าถูกรางวัลแปลว่าต้องประกาศผลแล้วแน่ๆ
          break;
        }
      }
    }

    // 4. กำหนดสถานะส่งกลับไปที่หน้าเว็บของลูกค้า
    if (isWinner) {
      // กรณีที่ 1: ถูกรางวัล
      return res.json({
        status: 'success',
        data: {
          status: 'win',
          billId: billId,
          customerName: targetBill.customerName,
          winDetails: winDetails,
          totalPayout: totalPayout
        }
      });
    } else if (hasBeenDrawn) {
      // กรณีที่ 2: ประกาศผลแล้ว แต่ไม่ถูกรางวัล (เจ้ามือกิน)
      return res.json({
        status: 'success',
        data: {
          status: 'lose', 
          billId: billId,
          customerName: targetBill.customerName
        }
      });
    } else {
      // กรณีที่ 3: หวยยังไม่ออก (รอตรวจผล)
      return res.json({
        status: 'success',
        data: {
          status: 'pending',
          billId: billId,
          customerName: targetBill.customerName
        }
      });
    }
  } catch (error) {
    console.error('Check Result Error:', error);
    res.status(500).json({ status: 'error', message: 'Internal Server Error' });
  }
});

// ==========================================
// 🕒 สรุปยอดขายและกำไรประจำวัน (ตอน 23:59 น.)
// ==========================================
cron.schedule('59 23 * * *', async () => {
  try {
    const today = new Date(); 
    today.setHours(0, 0, 0, 0);
    
    // 1. คำนวณยอดขายจากบิลของวันนี้
    const billsToday = await Bill.find({ createdAt: { $gte: today } });
    let totalSales = 0; 
    let totalItems = 0;
    billsToday.forEach(b => { 
        totalSales += b.totalAmount; 
        totalItems += b.items.length; 
    });

    if (billsToday.length > 0) {
      // 2. ดึงข้อมูลยอดจ่าย (ถูกรางวัล) จาก AppData
      const payoutDataRecord = await AppData.findOne({ key: 'payoutData' });
      let totalPayout = 0;
      
      if (payoutDataRecord && payoutDataRecord.value) {
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        const dateString = `${yyyy}-${mm}-${dd}`;

        const payoutObj = payoutDataRecord.value;
        for (let key in payoutObj) {
          if (key.includes(`(${dateString})`)) {
            totalPayout += payoutObj[key];
          }
        }
      }

      // 3. คำนวณกำไรสุทธิ
      let netProfit = totalSales - totalPayout;
      let profitEmoji = netProfit >= 0 ? '🟢' : '🔴';

      let msg = `📊 <b>สรุปยอดประจำวัน!</b> 📊\n`;
      msg += `📅 วันที่: ${new Date().toLocaleDateString('th-TH')}\n`;
      msg += `🧾 จำนวนบิล: ${billsToday.length} บิล (${totalItems} รายการ)\n`;
      msg += `━━━━━━━━━━━━━━\n`;
      msg += `📈 <b>ยอดขายรวม:</b> ${totalSales.toLocaleString()} ฿\n`;
      
      if (totalPayout > 0) {
        msg += `💸 <b>ลูกค้าถูกรางวัล:</b> -${totalPayout.toLocaleString()} ฿\n`;
        msg += `━━━━━━━━━━━━━━\n`;
        msg += `${profitEmoji} <b>กำไรสุทธิ:</b> ${netProfit.toLocaleString()} ฿\n`;
      } else {
        msg += `━━━━━━━━━━━━━━\n`;
        msg += `🟢 <b>กำไรสุทธิ:</b> ${netProfit.toLocaleString()} ฿ (ไม่มีรายจ่าย)\n`;
      }
      
      msg += `✅ พักผ่อนได้เลยครับ!`;

      sendTelegramNotify(msg);
    }
  } catch (error) { 
      console.error("Cron Job Error:", error); 
  }
}, { scheduled: true, timezone: "Asia/Bangkok" });

// ==========================================
// 🤖 API AI SCAN โพยหวย (เปลี่ยนมาใช้ OpenAI - GPT-4o-mini)
// ==========================================
app.post('/api/scan-bill', checkAuth, async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ status: 'error', message: 'ไม่พบรูปภาพ' });

    if (!process.env.OPENAI_API_KEY) {
        return res.status(500).json({ status: 'error', message: 'ยังไม่ได้ตั้งค่า OPENAI_API_KEY ในระบบหลังบ้าน' });
    }

    const imageUrl = imageBase64.startsWith('data:image') 
        ? imageBase64 
        : `data:image/jpeg;base64,${imageBase64}`;

    const prompt = `วิเคราะห์รูปภาพโพยหวยที่เขียนด้วยลายมือ และแปลงเป็น JSON Array เท่านั้น โครงสร้าง: [{"type": "รูปแบบ", "number": "เลข", "price": ราคา}]
    กฎการวิเคราะห์โพย:
    1. type ให้เลือกจาก: "3 บน", "3 โต๊ด", "2 บน", "2 ล่าง", "วิ่งบน", "วิ่งล่าง"
    2. price ต้องเป็นตัวเลข (Number) เท่านั้น
    3. หากเห็นการเขียนราคาแบบ "x" (เช่น 2x2, 5x5, 3x3) กำกับไว้ข้างกลุ่มตัวเลข หรือลากเส้นคลุม ให้ใช้ราคานั้นกับตัวเลข "ทุกตัว" ในกลุ่มนั้น
    4. การแยกประเภทจากเครื่องหมาย "x":
       - ถ้าเป็นเลข 2 ตัว (เช่น 09, 94) แล้วเขียน 2x2 ให้แยกเป็น 2 รายการ คือ "2 บน" ราคา 2 และ "2 ล่าง" ราคา 2
       - ถ้าเป็นเลข 3 ตัว (เช่น 468, 846) แล้วเขียน 3x3 ให้แยกเป็น 2 รายการ คือ "3 บน" ราคา 3 และ "3 โต๊ด" ราคา 3
    ห้ามอธิบายความ ห้ามมีข้อความอื่นใดๆ ตอบกลับมาแค่ JSON Array เท่านั้น`;

    const url = 'https://api.openai.com/v1/chat/completions';
    
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
        },
        body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [
                {
                    role: "user",
                    content: [
                        { type: "text", text: prompt },
                        { type: "image_url", image_url: { url: imageUrl } }
                    ]
                }
            ],
            max_tokens: 1500
        })
    });

    const data = await response.json();

    if (!response.ok) {
        console.error("OpenAI API Error:", JSON.stringify(data));
        return res.status(500).json({ status: 'error', message: data.error?.message || 'OpenAI ปฏิเสธการเชื่อมต่อ' });
    }

    const responseText = data.choices[0].message.content;
    const cleanJsonText = responseText.replace(/```json/g, '').replace(/```/g, '').trim();
    const parsedData = JSON.parse(cleanJsonText);

    res.json({ status: 'success', data: parsedData });
  } catch (error) {
    console.error("OCR Error:", error);
    res.status(500).json({ status: 'error', message: error.message || 'AI ไม่สามารถอ่านข้อมูลได้' });
  }
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`🚀 Server + WebSockets เปิดรันอยู่ที่พอร์ต ${PORT}`);
  sendTelegramNotify(`🚀 <b>System Online!</b>\nเซิร์ฟเวอร์ระบบ Super Dashboard Pro เริ่มทำงานและพร้อมรับโพยแล้วครับ!`);
});

const url = "https://join-huay-jha.onrender.com/keep-awake";
setInterval(async () => {
  try {
    const response = await fetch(url);
    if(response.ok) console.log("⏰ ปลุกเซิร์ฟเวอร์ตัวเองสำเร็จ");
  } catch (error) {
    console.error("⏰ ปลุกตัวเองล้มเหลว:", error.message);
  }
}, 14 * 60 * 1000);
